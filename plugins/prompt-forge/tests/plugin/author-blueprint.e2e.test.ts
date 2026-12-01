import { describe, expect, it, vi } from 'vitest';
import type { PackAuthorServices, PackInput } from '../../src/kernel/pack/types.js';
import type { BlueprintV1 } from '../../src/kernel/store/blueprint-schema.js';
import animaPack from '../../src/packs/anima/pack.js';

const previous: BlueprintV1 = {
  schema_version: 1,
  media: 'image',
  core: {
    concept: 'a girl on a rooftop at dusk',
    negative: [],
    characters: [{ id: 'S1', name: 'girl', appearance_anchors: ['long black hair'], continuity_lock: true }],
  },
  media_layer: {
    image: {
      count_gender: ['1girl'],
      pose_action: ['standing'],
      expression: ['soft smile'],
      scene_anchors: ['rooftop', 'dusk'],
      camera_angle: 'eye level',
    },
  },
};

function input(overrides: Partial<PackInput> = {}): PackInput {
  return { input: 'a girl on a rooftop at dusk', rating: 'safe', judgeMode: 'off', judgeModeExplicit: 'off', captain: 'off', enrich: false, ...overrides };
}

describe('Anima pack BlueprintV1 lifecycle', () => {
  it('loads, incrementally analyzes and saves by blueprintId without invoking semantic intent', async () => {
    const updated: BlueprintV1 = {
      ...previous,
      core: { ...previous.core, concept: 'a girl on a rainy rooftop at dusk' },
    };
    const runIntent = vi.fn<NonNullable<PackAuthorServices['runIntent']>>(async () => { throw new Error('intent must not run for blueprintId'); });
    const loadBlueprint = vi.fn(() => previous);
    const analyzeBlueprintIncremental = vi.fn(async () => updated);
    const saveBlueprint = vi.fn(async () => undefined);
    const outcome = await animaPack.run(input({ blueprintId: 'saved-blueprint' }), {
      author: { runIntent, loadBlueprint, analyzeBlueprintIncremental, saveBlueprint },
    });

    expect(loadBlueprint).toHaveBeenCalledWith('saved-blueprint');
    expect(analyzeBlueprintIncremental).toHaveBeenCalledWith(previous, 'a girl on a rooftop at dusk', undefined);
    expect(saveBlueprint).toHaveBeenCalledWith('saved-blueprint', expect.objectContaining({ media: 'image' }));
    expect(runIntent).not.toHaveBeenCalled();
    // 2026-12-01 I1：本用例 writer 缺席 → 兜底稿不冒充成功；蓝图链路断言不受影响
    expect(outcome.ok).toBe(false);
    expect(outcome.authorRecord?.topLevel?.blueprint_id).toBe('saved-blueprint');
    expect(outcome.authorRecord?.stage.targetSlotHint).toBe('t2i.prompt');
  });

  it('fails closed on a missing blueprint instead of silently starting a new intent', async () => {
    const runIntent = vi.fn<NonNullable<PackAuthorServices['runIntent']>>(async () => ({ missing: [] }));
    const outcome = await animaPack.run(input({ blueprintId: 'missing-blueprint' }), {
      author: {
        runIntent,
        loadBlueprint: () => undefined,
        analyzeBlueprintIncremental: async () => previous,
        saveBlueprint: async () => undefined,
      },
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.gates).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'blueprint_not_found', severity: 'critical' })]));
    expect(runIntent).not.toHaveBeenCalled();
  });
});
