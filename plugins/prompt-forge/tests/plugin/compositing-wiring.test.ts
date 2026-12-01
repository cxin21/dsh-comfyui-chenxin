import { describe, expect, it, vi } from 'vitest';
import type { PackDeps, PackInput, PackIntentRequest } from '../../src/kernel/pack/types.js';
import animaPack from '../../src/packs/anima/pack.js';

const semanticBlueprint = {
  schema_version: 1,
  media: 'image',
  core: {
    concept: 'a girl on a rooftop at dusk',
    scene: {
      environment: 'rooftop',
      time_of_day: 'dusk',
      weather: 'clear',
      lighting_idea: 'lantern light along the corridor',
    },
    style_hints: [],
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

function packInput(overrides: Partial<PackInput> = {}): PackInput {
  return {
    input: 'a girl on a rooftop at dusk',
    rating: 'safe',
    judgeMode: 'off',
    enrich: false,
    captain: 'off',
    ...overrides,
  };
}

describe('Anima pack compositing wiring', () => {
  it('uses deterministic composition when writer is unavailable and retains a nonempty fallback result', async () => {
    const outcome = await animaPack.run(packInput(), { author: { runIntent: async () => ({ semantic: semanticBlueprint, missing: [] }) } });

    // 2026-12-01 I1：writer 缺席 → 兜底稿不再冒充成功（旧契约 ok=true）。
    // status 是验收语义三态（awaiting_approval/completed/failed），兜底=验收未过=failed；result 照带
    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe('failed');
    expect(outcome.authorRecord?.topLevel).toMatchObject({ quality: 'fallback', fallbackUsed: true });
    expect(outcome.authorRecord?.stage.targetSlotHint).toBe('t2i.prompt');
    expect(outcome.result?.positive.trim().length).toBeGreaterThan(0);
    expect(outcome.advisories).toContain('writer_fallback_used:no_runner');
    expect(outcome.authorRecord?.stage.result.positive).toContain('safe');
  });

  it('routes semantic intent through the Anima pack contract without legacy brief enrich', async () => {
    const requests: PackIntentRequest[] = [];
    const runIntent = vi.fn(async (request: PackIntentRequest) => {
      requests.push(request);
      return { semantic: semanticBlueprint, missing: [] };
    });
    const roleCalls: string[] = [];
    const deps: PackDeps = {
      author: { runIntent },
      runAgent: async (roleId) => { roleCalls.push(roleId); throw new Error(`unexpected role ${roleId}`); },
    };

    const outcome = await animaPack.run(packInput({ enrich: false }), deps);
    const request = requests[0];

    // 2026-12-01 I1：本测试的 runAgent 对 writer 即 throw → 走兜底 → 兜底不再谎报 ok=true。
    // 本测试的职责是校验 request 契约（target/blueprintMode/…），ok 期望随新契约更新。
    expect(outcome.ok).toBe(false);
    expect(runIntent).toHaveBeenCalledTimes(1);
    expect(request).toMatchObject({
      target: 'anima',
      blueprintMode: true,
      blueprintExpectedMedia: 'image',
      compositingMode: true,
      outputLang: 'en',
    });
    expect(request).toHaveProperty('persona');
    expect(request).toHaveProperty('schema');
    expect(roleCalls).toEqual(['writer']);
    expect(outcome.authorRecord?.enrich).toBe(0);
  });
});
