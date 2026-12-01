import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import animaPack from '../../src/packs/anima/pack.js';
import { closeCatalog } from '../../src/packs/anima/knowledge/catalog.js';
import { getFeedback, getGeneration, recordFeedback, recordGeneration } from '../../src/kernel/store/feedback-store.js';
import { judgeTopLevel } from '../../src/tools/prompt-author.js';
import type { StageResult } from '../../src/kernel/stage/types.js';
import type { PackAuthorServices, PackDeps, PackInput, PackIntentDraft } from '../../src/kernel/pack/types.js';
import type { SemanticBlueprint } from '../../src/kernel/store/blueprint-semantic-schema.js';

const semantic: SemanticBlueprint = {
  schema_version: 1,
  media: 'image',
  core: { concept: 'a girl on a rooftop at dusk', scene: { environment: 'rooftop', time_of_day: 'dusk', weather: 'clear', lighting_idea: 'lantern light' }, style_hints: [] },
  subjects: [{ id: 'S1', count: 1, identity: 'a girl', appearance: 'long black hair', pose: 'standing', expression: 'soft smile' }],
  composition: { framing: 'full body', camera_angle: 'eye level', placement: 'right third' },
  mood: 'nocturnal',
  negative_hints: [],
};
const tags = [
  'long hair', 'short hair', 'twintails', 'ponytail', 'braid', 'bob cut', 'ahoge', 'hime cut',
  'blunt bangs', 'side ponytail', 'black hair', 'brown hair', 'blue hair', 'red hair', 'white hair',
  'purple hair', 'pink hair', 'grey hair', 'green hair', 'blonde hair', 'blue eyes', 'red eyes',
  'green eyes', 'brown eyes', 'purple eyes',
];
const writerOutput = JSON.stringify({
  tags: tags.map((text) => ({ text, source_concept: 'character appearance' })),
  nl: 'A girl with long hair stands on a rooftop at dusk.',
  negative: [],
});

function input(overrides: Partial<PackInput> = {}): PackInput {
  return { input: 'a girl on a rooftop at dusk', rating: 'safe', judgeMode: 'fast', judgeModeExplicit: 'fast', captain: 'off', enrich: false, ...overrides };
}
function successIntent(): PackAuthorServices['runIntent'] {
  return async (): Promise<PackIntentDraft> => ({ semantic, missing: [] });
}
afterAll(() => closeCatalog());

describe('Anima pack auditor and feedback-store contracts', () => {
  it('projects an auditor pass into the pack author record and StageResult feedback', async () => {
    const roles: string[] = [];
    const runAgent: NonNullable<PackDeps['runAgent']> = async (roleId) => {
      roles.push(roleId);
      if (roleId === 'writer') return writerOutput;
      if (roleId === 'auditor') return JSON.stringify({ verdict: 'pass', findings: [], praise: ['grounded details'] });
      throw new Error(`unexpected role ${roleId}`);
    };
    const outcome = await animaPack.run(input(), {
      author: { runIntent: successIntent() },
      runAgent,
      hasAgent: (roleId) => roleId === 'writer' || roleId === 'auditor',
    });

    expect(roles).toEqual(['writer', 'auditor']);
    // 2026-12-01 I1：writer 产物带 critical 门（nl_tag_overlap/tag_budget）+ 兜底 → 判决如实落账，
    // 旧契约 ok=true 是「有产物=可用」的谎报；auditor pass 与 result 照旧随行
    expect(outcome.ok).toBe(false);
    expect(outcome.authorRecord?.topLevel?.auditor).toMatchObject({ verdict: 'pass', findings: [] });
    expect(outcome.authorRecord?.stage.result).toMatchObject({ positive: expect.any(String), negative: expect.any(String) });
    expect(outcome.authorRecord?.stage.judgeFeedback).toEqual([]);
  });

  it('routes an auditor finding through the independent repair role and re-audits the repaired result', async () => {
    const roles: string[] = [];
    const repairPrompts: string[] = [];
    const runAgent: NonNullable<PackDeps['runAgent']> = async (roleId, taskText) => {
      roles.push(roleId);
      if (roleId === 'writer' || roleId === 'repairer') {
        if (roleId === 'repairer') repairPrompts.push(taskText);
        return writerOutput;
      }
      if (roleId === 'auditor' && roles.filter((seen) => seen === 'auditor').length === 1) {
        return JSON.stringify({ verdict: 'needs_revision', findings: [{ severity: 'major', dimension: 'tag-selection', problem: 'duplicate tag evidence', evidence: { tool: 'catalog', query: 'hair', result: 'canonical' }, requiredFix: 'remove unsupported tag' }], praise: [] });
      }
      if (roleId === 'auditor') return JSON.stringify({ verdict: 'pass', findings: [], praise: [] });
      throw new Error(`unexpected role ${roleId}`);
    };
    const outcome = await animaPack.run(input(), {
      author: { runIntent: successIntent() },
      runAgent,
      hasAgent: (roleId) => ['writer', 'auditor', 'repairer'].includes(roleId),
    });

    expect(roles[0]).toBe('writer');
    expect(roles.filter((role) => role === 'auditor').length).toBeGreaterThanOrEqual(2);
    expect(roles.filter((role) => role === 'repairer').length).toBeGreaterThanOrEqual(1);
    expect(repairPrompts[0]).toContain('remove unsupported tag');
    // 2026-12-01 I1：修复轮后机审 critical 仍在（repairer 返回同一产物）+ 兜底 → ok 不再谎报 true
    expect(outcome.ok).toBe(false);
    expect(outcome.authorRecord?.repairRounds).toBeGreaterThan(0);
    expect(outcome.authorRecord?.stage.result.positive).not.toBe('');
    expect(outcome.authorRecord?.topLevel?.auditor).toMatchObject({ verdict: 'pass' });
  });

  it('omits rule-critical skipped judge metadata but keeps ordinary judge projection fields', () => {
    const skipped = {
      ok: true, result: {}, gates: [], advisories: [], assumptions: [], targetSlotHint: 't2i.prompt',
      judge: { skipped: true, reason: 'rule_critical' },
    } as unknown as StageResult;
    expect(judgeTopLevel(skipped)).toEqual({});

    const judged = {
      ...skipped,
      judge: { verdict: 'pass', score: 92 },
      debate: { rounds: [{ round: 1 }] },
      judgeFeedback: ['retain the key detail'],
    } as unknown as StageResult;
    expect(judgeTopLevel(judged)).toMatchObject({
      judge: { verdict: 'pass', score: 92 },
      debate: { rounds: [{ round: 1 }] },
      judgeFeedback: ['retain the key detail'],
    });
  });

  it('stores generation and human feedback independently of the author tool', () => {
    const directory = mkdtempSync(join(tmpdir(), 'author-feedback-store-'));
    const dbPath = join(directory, 'feedback.sqlite');
    const id = 'gen_pack_contract';
    const sourceInput = 'a girl on a rooftop at dusk';
    const finalOutput = JSON.stringify({ positive: 'safe, 1girl, long hair', negative: 'bad anatomy' });
    try {
      recordGeneration(dbPath, {
        id, created_at: Date.now(), target: 'anima', judge_mode: 'fast',
        input_digest: createHash('sha256').update(sourceInput, 'utf8').digest('hex'),
        final_output: finalOutput, judge_score: 92, judge_verdict: 'pass', repair_rounds: 1, enrich: 0, rating: 'safe',
      });
      expect(getGeneration(dbPath, id)).toMatchObject({ target: 'anima', judge_score: 92, judge_verdict: 'pass', final_output: finalOutput });
      expect(recordFeedback(dbPath, { generation_id: id, rating: 5, tags: ['accurate'], notes: 'kept the requested details' })).toEqual({ ok: true });
      expect(getFeedback(dbPath, id)).toMatchObject({ rating: 5, tags: ['accurate'], notes: 'kept the requested details' });
      expect(recordFeedback(dbPath, { generation_id: 'missing-generation', rating: 3 })).toEqual({ ok: false, code: 'generation_not_found' });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
