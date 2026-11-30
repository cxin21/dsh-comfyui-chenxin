import { describe, expect, it, vi } from 'vitest';
import { orchestrateCompositing } from '../../../src/packs/anima/pipeline/index.js';
import type { SemanticBlueprint } from '../../../src/kernel/store/blueprint-semantic-schema.js';
import type { CaptainPlanV1 } from '../../../src/kernel/captain/plan.js';

// captain M1（spec 2026-11-24-captain-orchestration-design）：plan 消费面最小验证——
// enrich lean 跳过 S2；plan=null/缺省与现状逐位一致（D7/机器门不受计划影响）。

const V0: SemanticBlueprint = {
  schema_version: 1,
  media: 'image',
  core: {
    concept: 'a girl on a rooftop at dusk',
    scene: {
      environment: 'rooftop',
      time_of_day: 'dusk',
      weather: 'clear',
      lighting_idea: 'paper lanterns along the corridor',
    },
    style_hints: ['cel shading'],
  },
  subjects: [
    {
      id: 'S1',
      count: 1,
      identity: 'a girl',
      appearance: 'long black hair',
      pose: 'standing',
      expression: 'soft smile',
    },
  ],
  composition: { framing: 'full body', camera_angle: 'eye level', placement: 'right third' },
  mood: 'nocturnal',
  negative_hints: [],
};

const VALID_OUT = JSON.stringify({
  tags: [
    { text: 'long black hair', source_concept: 'S1.appearance' },
    { text: 'standing', source_concept: 'S1.pose' },
    { text: 'full body', source_concept: 'composition.framing' },
    { text: 'paper lanterns along the corridor', source_concept: 'core.scene.lighting_idea' },
    { text: 'cel shading', source_concept: 'core.style_hints[0]' },
  ],
  nl: 'She sits on the right third of the frame. Lantern light keeps her face exposed with no silhouette.',
  negative: [],
});

const PASS_AUDITOR = JSON.stringify({ verdict: 'pass', findings: [] });
const SEARCH = (q: string) => [{ prompt_form: q, match_type: 'canonical', usage_count: 1000 }];

const BASE_DEPS = {
  writerRunner: async () => VALID_OUT,
  auditorRunner: async () => PASS_AUDITOR,
  search: SEARCH,
};

describe('orchestrateCompositing plan 消费（captain M1）', () => {
  it('plan.enrich.depth=lean → 跳过 S2（enrichRunner 不被调用），专项 advisory，出稿不受影响', async () => {
    const enrichRunner = vi.fn(async () => {
      throw new Error('enrich must not run');
    });
    const plan: CaptainPlanV1 = {
      enrich: { depth: 'lean' },
      draft: { strategy: 'single' },
      repair: { strategy: 'local', maxRounds: 2 },
      auditor: { mode: 'fast' },
    };
    const outcome = await orchestrateCompositing(V0, 'explicit', { ...BASE_DEPS, enrichRunner }, {
      minTags: 0,
      plan,
    });
    expect(enrichRunner).not.toHaveBeenCalled();
    expect(outcome.advisories).toContain('enrich_skipped:captain_lean');
    expect(outcome.ok).toBe(true);
    expect(outcome.fallbackUsed).toBe(false);
    // lean 时 v1 = v0 直通
    expect(outcome.v1.core.concept).toBe(V0.core.concept);
  });

  it('plan.enrich.depth=full → 照常调 S2（enrichRunner 被调用）', async () => {
    const enrichRunner = vi.fn(async () =>
      JSON.stringify({ set: { mood: 'nocturnal, quietly tense' }, additions: {} }),
    );
    const plan: CaptainPlanV1 = {
      enrich: { depth: 'full' },
      draft: { strategy: 'single' },
      repair: { strategy: 'local', maxRounds: 2 },
      auditor: { mode: 'fast' },
    };
    const outcome = await orchestrateCompositing(V0, 'explicit', { ...BASE_DEPS, enrichRunner }, {
      minTags: 0,
      plan,
    });
    expect(enrichRunner).toHaveBeenCalledTimes(1);
    expect(outcome.ok).toBe(true);
    expect(outcome.advisories).not.toContain('enrich_skipped:captain_lean');
  });

  it('plan=null → 行为与现状逐位一致（无 captain advisory）', async () => {
    const outcome = await orchestrateCompositing(V0, 'explicit', { ...BASE_DEPS }, { minTags: 0, plan: null });
    expect(outcome.ok).toBe(true);
    expect(outcome.advisories.join()).not.toContain('captain');
  });
});
