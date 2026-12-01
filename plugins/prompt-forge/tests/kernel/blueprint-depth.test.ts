import { describe, expect, it } from 'vitest';
import {
  renderCamera,
  renderDepth,
  renderLighting,
  renderMaterial,
  renderPalette,
  renderShotFrame,
  renderTexture,
  renderTransition,
  resolveStyle,
} from '../../src/kernel/store/blueprint-depth.js';
import type { SemanticBlueprint } from '../../src/kernel/store/blueprint-semantic-schema.js';
import type { StylePresetV2 } from '../../src/kernel/styles/schema.js';

const base = (): StylePresetV2 =>
  ({
    id: 'after_dark',
    name: '深夜',
    category: 'anime',
    rating: 'safe',
    theme: 'x',
    palette: 'neon',
    fragments: { image: 'neon noir, wet asphalt', video: 'neon noir' },
    negative_hints: ['flat lighting'],
    artist_hints: [],
    artist_max: 3,
    applies_to: ['anima'],
    source: 'hand-authored',
  }) as StylePresetV2;

const emptyBlueprint = (): SemanticBlueprint =>
  ({ subjects: [], composition: {}, core: {}, verbatim_constraints: [] }) as unknown as SemanticBlueprint;

describe('blueprint-depth · 空值纪律', () => {
  it('无任何纵深字段时渲染为空串，不产占位符', () => {
    expect(renderLighting(undefined)).toBe('');
    expect(renderPalette(undefined)).toBe('');
    expect(renderCamera(undefined)).toBe('');
    expect(renderTexture(undefined)).toBe('');
    expect(renderMaterial(undefined)).toBe('');
    const depth = renderDepth(emptyBlueprint(), [], 'safe');
    expect(depth.nl).toBe('');
    expect(depth.tagCandidates).toEqual([]);
    expect(depth.negativeCandidates).toEqual([]);
    expect(depth.advisories).toEqual([]);
  });

  it('不出现 unspecified / 未指定 这类填充词', () => {
    const depth = renderDepth(emptyBlueprint(), [], 'safe');
    expect(depth.nl).not.toMatch(/unspecified|未指定/i);
  });
});

describe('blueprint-depth · 光照', () => {
  it('质量/类型/方向/色温/强度都成句', () => {
    const text = renderLighting({
      key: { quality: 'soft', type: 'directional', direction: 'side_left', color_temp_k: 4300, intensity: 0.8 },
    });
    expect(text).toContain('soft');
    expect(text).toContain('directional');
    expect(text).toContain('from the left');
    expect(text).toContain('4300K');
    expect(text).toContain('0.80');
  });

  it('只给部分字段时只用给出的部分', () => {
    const text = renderLighting({ key: { direction: 'back' } });
    expect(text).toContain('from behind');
    expect(text).not.toContain('K,');
  });

  it('认不出的光照枚举被丢弃，不留空槽（h3 的 shot.lighting 不经归一化）', () => {
    const text = renderLighting({ key: { direction: 'behind' as never } });
    expect(text).toBe('key light');
  });
});

describe('blueprint-depth · 镜头与材质', () => {
  it('镜头渲染焦段与景深', () => {
    const text = renderCamera({ focal_length_mm: 85, dof: 'shallow' });
    expect(text).toContain('85mm');
    expect(text).toContain('shallow depth of field');
  });

  it('材质按粗糙度分三档', () => {
    expect(renderMaterial({ roughness: 0.2 })).toContain('glossy');
    expect(renderMaterial({ roughness: 0.5 })).toContain('satin surface');
    expect(renderMaterial({ roughness: 0.8 })).toContain('matte');
  });

  it('纹理的颗粒度 0 出 clean 而不是空', () => {
    expect(renderTexture({ grain: 0 })).toContain('grain-free');
  });
});

describe('blueprint-depth · 风格预设接线', () => {
  it('命中预设：fragments.image 进 tagCandidates，negative_hints 进 negativeCandidates', () => {
    const r = resolveStyle({ preset_id: 'after_dark' }, [base()], 'safe');
    expect(r.advisories).toEqual([]);
    expect(r.styleHints.join(' ')).toContain('neon noir');
    expect(r.negativeHints).toContain('flat lighting');
  });

  it('未命中预设 fail-soft 并给 style_preset_unknown', () => {
    const r = resolveStyle({ preset_id: 'nope' }, [base()], 'safe');
    expect(r.advisories).toContain('style_preset_unknown:nope');
  });

  it('预设分级高于本次声明时拦下并给 style_preset_rating_blocked', () => {
    const risky = { ...base(), id: 'risky', rating: 'explicit' } as StylePresetV2;
    const r = resolveStyle({ preset_id: 'risky' }, [risky], 'safe');
    expect(r.advisories).toContain('style_preset_rating_blocked:risky');
    expect(r.styleHints).toEqual([]);
  });

  it('artist_hints 受 artist_max 封顶', () => {
    const p = { ...base(), artist_hints: ['a', 'b', 'c', 'd'], artist_max: 2 } as StylePresetV2;
    const r = resolveStyle({ preset_id: 'after_dark' }, [p], 'safe');
    expect(r.artistHints).toEqual(['a', 'b']);
  });
});

describe('blueprint-depth · h3 镜头字段化', () => {
  it('景别在机位之前（验收判据 §4.6）', () => {
    const text = renderShotFrame({ shot_size: 'mcu', camera_angle: 'low' });
    expect(text).toBe('medium close-up, low angle');
    expect(text.indexOf('medium close-up')).toBeLessThan(text.indexOf('low angle'));
  });

  it('认不出的枚举跳过而不是渲染成占位符', () => {
    expect(renderShotFrame({ shot_size: 'unknown_size' })).toBe('');
    expect(renderShotFrame({})).toBe('');
  });

  it('焦段可给字符串或数字', () => {
    expect(renderShotFrame({ lens: '85mm' })).toBe('85mm');
    expect(renderShotFrame({ lens: { focal_length_mm: 50 } })).toBe('50mm lens');
  });

  it('transition 词面映射，未指定返回 undefined', () => {
    expect(renderTransition('cut')).toBe('a hard cut');
    expect(renderTransition('none')).toBe('no cut');
    expect(renderTransition(undefined)).toBeUndefined();
    expect(renderTransition('扯淡')).toBeUndefined();
  });
});

describe('blueprint-depth · 构图法则（composition.rule）', () => {
  it('枚举归一：空格/横线/大小写都能认', async () => {
    const { renderCompositionRule } = await import('../../src/kernel/store/blueprint-depth.js');
    expect(renderCompositionRule('rule_of_thirds')).toBe('rule-of-thirds composition');
    expect(renderCompositionRule('Rule of Thirds')).toBe('rule-of-thirds composition');
    expect(renderCompositionRule('RULE-OF-THIRDS')).toBe('rule-of-thirds composition');
    expect(renderCompositionRule('centered')).toBe('centered composition');
    expect(renderCompositionRule('golden_ratio')).toBe('golden-ratio composition');
  });

  it('认不出的值返回空串，不在句子里留空槽', async () => {
    const { renderCompositionRule } = await import('../../src/kernel/store/blueprint-depth.js');
    expect(renderCompositionRule('whatever')).toBe('');
    expect(renderCompositionRule(undefined)).toBe('');
    expect(renderCompositionRule('')).toBe('');
  });

  it('renderDepth 的 nl 带上构图法则句', () => {
    const bp = emptyBlueprint();
    bp.composition = { framing: 'medium shot', camera_angle: 'eye level', placement: 'center', rule: 'rule_of_thirds' } as never;
    const depth = renderDepth(bp, [], 'safe');
    expect(depth.nl).toContain('rule-of-thirds composition');
  });
});
