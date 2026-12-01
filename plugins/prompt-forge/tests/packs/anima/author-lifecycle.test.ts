import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import animaPack from '../../../src/packs/anima/pack.js';
import { closeCatalog } from '../../../src/packs/anima/knowledge/catalog.js';
import type { PackAuthorServices, PackDeps, PackInput, PackIntentDraft } from '../../../src/kernel/pack/types.js';
import type { SemanticBlueprint } from '../../../src/kernel/store/blueprint-semantic-schema.js';
import type { BlueprintV1 } from '../../../src/kernel/store/blueprint-schema.js';
import { CallerCancelledError } from '../../../src/kernel/llm/cancel.js';

const semantic: SemanticBlueprint = {
  schema_version: 1,
  media: 'image',
  core: {
    concept: 'a girl on a rooftop at dusk',
    scene: { environment: 'rooftop', time_of_day: 'dusk', weather: 'clear', lighting_idea: 'lantern light' },
    style_hints: [],
  },
  subjects: [{ id: 'S1', count: 1, identity: 'a girl', appearance: 'long black hair', pose: 'standing', expression: 'soft smile' }],
  composition: { framing: 'full body', camera_angle: 'eye level', placement: 'right third' },
  mood: 'nocturnal',
  negative_hints: [],
};

const writerOutput = (tags: string[]) => JSON.stringify({
  tags: tags.map((text) => ({ text, source_concept: 'a girl appearance' })),
  nl: 'a girl with long hair standing on a rooftop at dusk',
  negative: [],
});
const canonicalAppearanceTags = [
  'long hair', 'short hair', 'twintails', 'ponytail', 'braid', 'bob cut', 'ahoge', 'hime cut',
  'blunt bangs', 'side ponytail', 'black hair', 'brown hair', 'blue hair', 'red hair', 'white hair',
  'purple hair', 'pink hair', 'grey hair', 'green hair', 'blonde hair', 'blue eyes', 'red eyes',
  'green eyes', 'brown eyes', 'purple eyes', 'gold eyes', 'heterochromia', 'glasses', 'blush', 'mole',
];
const extendedCanonicalAppearanceTags = [
  ...canonicalAppearanceTags,
  'freckles', 'hair ornament', 'hair ribbon', 'hairclip', 'headband', 'hair bobbles', 'cone hairbun',
  'double bun', 'hair flower', 'hair rings', 'hair beads',
];

function input(overrides: Partial<PackInput> = {}): PackInput {
  return { input: 'a girl on a rooftop at dusk', rating: 'safe', judgeMode: 'off', judgeModeExplicit: 'off', captain: 'off', ...overrides };
}

function deps(author: PackAuthorServices, overrides: Partial<PackDeps> = {}): PackDeps {
  return { author, ...overrides };
}

function successIntent(): PackAuthorServices['runIntent'] {
  return async () => ({ semantic, missing: [] });
}

afterAll(() => closeCatalog());

describe('Anima pack.run author lifecycle', () => {
  it('retries one malformed semantic intent draft, then composes a real fallback result', async () => {
    const requests: Array<{ round: number; feedback?: string; compositingMode?: boolean; persona?: string; schema?: string }> = [];
    const runIntent: NonNullable<PackAuthorServices['runIntent']> = async (request) => {
      requests.push(request);
      return request.round === 0
        ? { semantic: { schema_version: 99 }, missing: [] }
        : { semantic, missing: [] };
    };

    const outcome = await animaPack.run(input(), deps({ runIntent }));

    expect(requests.map(({ round }) => round)).toEqual([0, 1]);
    expect(requests[0]?.compositingMode).toBe(true);
    expect(requests[0]?.persona).toBe(animaPack.agents.roles.author?.persona);
    expect(requests[0]?.schema).toBeDefined();
    expect(requests[1]?.feedback).toContain('semantic schema');
    // 2026-12-01 I1：writer 缺席走兜底 → 兜底稿不再谎报 ok=true；产物仍随行（positive 非空）
    expect(outcome.ok).toBe(false);
    expect(outcome.result.positive).not.toBe('');
    expect(outcome.authorRecord?.stage.targetSlotHint).toBe('t2i.prompt');
    expect(outcome.authorRecord?.stage.advisories).toContain('writer_fallback_used');
    expect(outcome.authorRecord?.topLevel?.fallbackUsed).toBe(true);
  });

  it('does not retry intent transport failures and reports a pack failure gate', async () => {
    const runIntent = vi.fn(async (): Promise<PackIntentDraft> => {
      throw new Error('transport_unavailable: role executor disconnected');
    });

    const outcome = await animaPack.run(input(), deps({ runIntent }));

    expect(runIntent).toHaveBeenCalledTimes(1);
    expect(outcome.ok).toBe(false);
    expect(outcome.gates).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: 'intent_failed', severity: 'critical' }),
    ]));
    expect(outcome.authorRecord?.stage.ok).toBe(false);
  });

  it('passes semantic intent through writer, machine audit and independent repair roles', async () => {
    const roles: string[] = [];
    const repairPrompts: string[] = [];
    const runAgent = vi.fn(async (roleId: string, taskText: string) => {
      roles.push(roleId);
      if (roleId === 'writer') return writerOutput(['蓝色短发']);
      if (roleId === 'repairer') {
        repairPrompts.push(taskText);
        return writerOutput(canonicalAppearanceTags.slice(0, 25));
      }
      throw new Error(`unexpected role ${roleId}`);
    });
    const runIntent = vi.fn(successIntent());
    const outcome = await animaPack.run(input({ judgeRepair: true }), deps({ runIntent }, {
      runAgent,
      hasAgent: (roleId) => roleId === 'writer' || roleId === 'repairer',
    }));

    expect(runIntent).toHaveBeenCalledTimes(1);
    expect(roles).toEqual(['writer', 'repairer', 'repairer']);
    expect(repairPrompts[0]).toContain('cjk_in_positive');
    expect(repairPrompts[0]).toContain('cjk_in_positive(critical)');
    expect(repairPrompts[0]).toContain('CJK characters in positive; writer output must be English');
    expect(repairPrompts[0]).toContain('蓝色短发');
    expect(outcome.authorRecord?.repairRounds).toBe(2);
    expect(outcome.authorRecord?.repaired).toBe(true);
    expect(outcome.advisories).toContain('loop_exhausted:true');
    expect(outcome.authorRecord?.stage.gates.some((gate) => gate.rule === 'cjk_in_positive')).toBe(false);
    expect(outcome.result.positive).not.toBe('');
  });

  it('carries important tag-budget detail into independent repair instructions', async () => {
    const repairPrompts: string[] = [];
    const roles: string[] = [];
    const runAgent = vi.fn(async (roleId: string, taskText: string) => {
      roles.push(roleId);
      if (roleId === 'writer') return writerOutput([...extendedCanonicalAppearanceTags, '蓝色短发']);
      if (roleId === 'repairer') {
        repairPrompts.push(taskText);
        return writerOutput(canonicalAppearanceTags.slice(0, 25));
      }
      throw new Error(`unexpected role ${roleId}`);
    });
    const outcome = await animaPack.run(input({ judgeRepair: true }), deps({ runIntent: successIntent() }, {
      runAgent,
      hasAgent: (roleId) => roleId === 'writer' || roleId === 'repairer',
    }));

    expect(roles[0]).toBe('writer');
    expect(roles.slice(1).every((role) => role === 'repairer')).toBe(true);
    expect(repairPrompts[0]).toContain('tag_budget(critical)');
    expect(repairPrompts[0]).toContain('42 outside [20,40]');
    expect(repairPrompts[0]).toContain('cone hairbun');
    expect(repairPrompts[0]).toContain('cjk_in_positive(critical)');
    expect(repairPrompts[0]).toContain('CJK characters in positive; writer output must be English');
    expect(roles).toEqual(['writer', 'repairer', 'repairer']);
    expect(outcome.authorRecord?.repairRounds).toBe(2);
    expect(outcome.advisories).toContain('loop_exhausted:true');
    expect(outcome.authorRecord?.stage.result.positive).not.toBe('');
  });

  it('preserves deterministic fallback and auditor result in the pack author record', async () => {
    const roles: string[] = [];
    const runAgent = vi.fn(async (roleId: string) => {
      roles.push(roleId);
      if (roleId === 'writer') return writerOutput(canonicalAppearanceTags.slice(0, 25));
      if (roleId === 'auditor') return JSON.stringify({ verdict: 'pass', findings: [] });
      throw new Error(`unexpected role ${roleId}`);
    });
    const outcome = await animaPack.run(input({ judgeMode: 'fast', judgeRepair: false }), deps({ runIntent: successIntent() }, {
      runAgent,
      hasAgent: (roleId) => roleId === 'writer' || roleId === 'auditor',
    }));

    expect(roles).toEqual(['writer', 'auditor']);
    // 2026-12-01 I1：兜底稿 + auditor pass → 判决如实落账，但兜底稿不冒充成功
    expect(outcome.ok).toBe(false);
    expect(outcome.authorRecord?.stage.result).toMatchObject({ positive: expect.any(String), negative: expect.any(String) });
    expect(outcome.authorRecord?.stage.gates).toEqual(outcome.gates);
    expect(outcome.authorRecord?.topLevel).toMatchObject({ phase_status: 'failed', quality: 'fallback', fallbackUsed: true, auditor: { verdict: 'pass' } });
    expect(outcome.authorRecord?.repairRounds).toBe(0);
  });

  it('keeps a successful prompt when BlueprintV1 persistence fails and reports the advisory', async () => {
    const saveBlueprint = vi.fn(async () => { throw new Error('settings store unavailable'); });
    const outcome = await animaPack.run(input({ generationId: 'gen_persistence_case' }), deps({
      runIntent: successIntent(),
      saveBlueprint,
    }));

    expect(saveBlueprint).toHaveBeenCalledWith('gen_persistence_case', expect.objectContaining({ media: 'image' }));
    // 2026-12-01 I1：本用例 writer 缺席 → 兜底稿；persistence 失败不吞产物（positive 非空、advisory 在），
    // 但兜底稿不再谎报 ok=true
    expect(outcome.ok).toBe(false);
    expect(outcome.result.positive).not.toBe('');
    expect(outcome.advisories).toContain('blueprint_save_failed:settings store unavailable');
    expect(outcome.authorRecord?.topLevel).not.toHaveProperty('blueprint_id');
  });

  it('returns captain fallback when the declared captain service fails', async () => {
    const runCaptain = vi.fn(async () => { throw new Error('captain transport failed'); });
    const outcome = await animaPack.run(input({ captain: 'on' }), deps({ runIntent: successIntent(), runCaptain }));

    expect(runCaptain).toHaveBeenCalledTimes(1);
    expect(outcome.advisories.some((advisory) => advisory.startsWith('captain_fallback:'))).toBe(true);
    expect(outcome.authorRecord?.topLevel?.captain).toMatchObject({ source: 'fallback' });
  });

  it('does not invoke captain when the host reports no captain agent', async () => {
    const runCaptain = vi.fn(async () => { throw new Error('must not run'); });
    const outcome = await animaPack.run(input({ captain: 'on' }), deps({ runIntent: successIntent(), runCaptain }, {
      hasAgent: (roleId) => roleId !== 'captain',
    }));

    expect(runCaptain).not.toHaveBeenCalled();
    // 2026-12-01 I1：本用例 writer 缺席 → 兜底稿不冒充成功
    expect(outcome.ok).toBe(false);
    expect(outcome.authorRecord?.topLevel?.captain).toMatchObject({ source: 'fallback' });
  });

  it('loads, incrementally analyzes and saves the BlueprintV1 form without a cast at the pack boundary', async () => {
    const previous: BlueprintV1 = {
      schema_version: 1,
      media: 'image',
      core: { concept: 'a girl on a rooftop at dusk', negative: [], characters: [{ id: 'S1', name: 'girl', appearance_anchors: ['long black hair'], continuity_lock: true }] },
      media_layer: { image: { count_gender: ['1girl'], pose_action: ['standing'], expression: ['soft smile'], scene_anchors: ['rooftop', 'dusk'], camera_angle: 'eye level' } },
    };
    const updated: BlueprintV1 = {
      ...previous,
      core: { ...previous.core, concept: 'a girl on a rainy rooftop at dusk' },
    };
    const loadBlueprint = vi.fn(() => previous);
    const analyzeBlueprintIncremental = vi.fn(async () => updated);
    const saveBlueprint = vi.fn(async () => undefined);
    const outcome = await animaPack.run(input({ blueprintId: 'saved-blueprint' }), deps({ loadBlueprint, analyzeBlueprintIncremental, saveBlueprint }));

    expect(loadBlueprint).toHaveBeenCalledWith('saved-blueprint');
    expect(analyzeBlueprintIncremental).toHaveBeenCalledWith(previous, 'a girl on a rooftop at dusk', undefined);
    expect(saveBlueprint).toHaveBeenCalledWith('saved-blueprint', expect.objectContaining({ media: 'image' }));
    // 2026-12-01 I1：本用例 writer 缺席 → 兜底稿不冒充成功；蓝图链路断言不受影响
    expect(outcome.ok).toBe(false);
    expect(outcome.authorRecord?.topLevel?.blueprint_id).toBe('saved-blueprint');
  });

  it('records every role hop on disk when the host provides a run directory', async () => {
    const runDir = await mkdtemp(join(tmpdir(), 'forg-anima-hops-'));
    try {
      const runAgent = vi.fn(async (roleId: string) => {
        if (roleId === 'writer') return writerOutput(canonicalAppearanceTags.slice(0, 25));
        if (roleId === 'auditor') return JSON.stringify({ verdict: 'pass', findings: [] });
        throw new Error(`unexpected role ${roleId}`);
      });
      await animaPack.run(input({ judgeMode: 'fast' }), deps({ runIntent: successIntent() }, {
        runAgent,
        hasAgent: (roleId) => roleId === 'writer' || roleId === 'auditor',
        runDir,
      }));

      const writer = await readFile(join(runDir, 'hop-03-writer.md'), 'utf8');
      expect(writer).toContain('## 交付物');
      expect(writer).toContain('role: writer');
      expect(writer).toMatch(/checksum: sha256:[a-f0-9]{64}/);
      const auditor = await readFile(join(runDir, 'hop-04-auditor.md'), 'utf8');
      expect(auditor).toContain('role: auditor');
      expect(auditor).toContain('pass');
      const board = await readFile(join(runDir, 'board.md'), 'utf8');
      expect(board).toContain('| 3 | writer | 1 | ok |');
      expect(board).toContain('| 4 | auditor | 1 | ok |');
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });

  it('rethrows caller cancellation rather than converting it to a failed pack outcome', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(animaPack.run(input(), deps({ runIntent: successIntent() }, { signal: controller.signal })))
      .rejects.toBeInstanceOf(CallerCancelledError);
  });
});
