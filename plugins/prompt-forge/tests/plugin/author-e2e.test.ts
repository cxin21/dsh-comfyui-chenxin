import { afterAll, describe, expect, it, vi } from 'vitest';
import animaPack from '../../src/packs/anima/pack.js';
import h3Pack from '../../src/packs/h3/pack.js';
import type { PackAuthorServices, PackDeps, PackInput } from '../../src/kernel/pack/types.js';
import type { SemanticBlueprint } from '../../src/kernel/store/blueprint-semantic-schema.js';
import { closeCatalog } from '../../src/packs/anima/knowledge/catalog.js';
import { D_SCRIPT_IR, dBeat, dShot } from './helpers.js';

const semantic: SemanticBlueprint = {
  schema_version: 1,
  media: 'image',
  core: { concept: 'cat portrait', scene: { environment: 'studio', time_of_day: '', weather: '', lighting_idea: 'softbox' }, style_hints: [] },
  subjects: [{ id: 'S1', count: 1, identity: 'cat', appearance: 'orange fur', pose: 'sitting', expression: 'calm' }],
  composition: { framing: 'portrait', camera_angle: 'eye level', placement: 'center' },
  mood: 'calm',
  negative_hints: [],
};

function input(overrides: Partial<PackInput> = {}): PackInput {
  return { input: 'cat portrait', rating: 'safe', judgeMode: 'off', judgeModeExplicit: 'off', captain: 'off', enrich: false, ...overrides };
}

function intentService(): PackAuthorServices['runIntent'] {
  return async () => ({ semantic, missing: [] });
}

afterAll(() => closeCatalog());

describe('model pack authoring end to end', () => {
  it('Anima pack runs semantic intent through deterministic composition and returns the pack StageResult', async () => {
    const runIntent = vi.fn(intentService());
    const outcome = await animaPack.run(input(), { author: { runIntent } });

    expect(runIntent).toHaveBeenCalledTimes(1);
    expect(runIntent.mock.calls[0]?.[0]).toMatchObject({ target: 'anima', compositingMode: true, blueprintExpectedMedia: 'image' });
    expect(outcome.ok).toBe(false); // 2026-12-01 I1：writer 缺席走兜底，兜底稿不再谎报 ok=true
    expect(outcome.authorRecord?.stage.targetSlotHint).toBe('t2i.prompt');
    expect(outcome.authorRecord?.stage.result).toMatchObject({ positive: expect.any(String), negative: expect.any(String) });
    expect(outcome.authorRecord?.stage.result.positive).toContain('safe');
    expect(outcome.authorRecord?.topLevel?.fallbackUsed).toBe(true);
  });

  it('H3 pack runs the directing roles, compiles the storyboard and returns the pack StageResult', async () => {
    const beat = dBeat('B01', [dShot('B01-S1', 4)]);
    const roles: string[] = [];
    const deps: PackDeps = {
      runAgent: async (roleId) => {
        roles.push(roleId);
        if (roleId === 'script-analyst') return JSON.stringify(D_SCRIPT_IR);
        if (roleId === 'beat-director') return JSON.stringify({ beats: [beat] });
        if (roleId === 'writer') return JSON.stringify({ shots: [{ what: 'A cat stretches', who: 'S1', duration: 4, camera: 'slow push in', action: 'The cat stretches.', micro: 'Its paws extend.', carry: 'It settles back.', ambient: 'quiet room', dialogue: null }] });
        if (roleId === 'continuity-auditor') return JSON.stringify({ verdict: 'pass', findings: [] });
        if (roleId === 'repairer') return JSON.stringify({});
        throw new Error(`unexpected H3 role: ${roleId}`);
      },
    };

    const outcome = await h3Pack.run({ script: 'A cat stretches in a quiet room.' }, deps);

    expect(roles).toContain('script-analyst');
    expect(roles).toContain('beat-director');
    expect(roles).toContain('writer');
    expect(outcome.ok).toBe(true);
    expect(outcome.authorRecord?.stage.targetSlotHint).toBe('t2v.prompt');
    expect(outcome.authorRecord?.stage.result).toMatchObject({ text: expect.stringContaining('[Shot 1]') });
    expect(outcome.authorRecord?.stage.gates.every((gate) => gate.severity !== 'critical')).toBe(true);
  });
});
