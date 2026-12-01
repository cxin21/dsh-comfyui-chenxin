/**
 * 蓝图纵深 v2 的确定性渲染层（spec docs/specs/2026-11-30-blueprint-depth-v2.md §2.2）
 *
 * 为什么要有这一层：结构化字段本身不是目的。写进蓝图的 `lighting.key.color_temp_k = 4300`
 * 只有被翻成一句模型能读的话（"hard key light from the left at 4300K"）才对出稿有用；
 * 翻法是确定性的，所以它属于 kernel，不属于某个 pack 的提示词。
 *
 * 每条规则都收紧了取值范围（见 blueprint-semantic-schema.ts 的 coerce*），因此这里可以假设
 * 输入已经合法。所有函数都遵守同一条空值纪律：**没有输入就返回空串**，绝不产出
 * "lighting: unspecified" 这类占位符——那会把「模型没提」变成「模型说了句废话」。
 */

import type {
  CameraField,
  LightingDirection,
  LightingField,
  LightQuality,
  LightType,
  PaletteField,
  StyleField,
  SubjectMaterial,
  TextureField,
  TextureMedium,
  GradingLook,
} from './blueprint-semantic-schema.js';
import type { Rating } from '../types.js';
import type { StylePresetV2 } from '../styles/schema.js';

/* ── 词汇映射 ─────────────────────────────────────────────────────────────── */

const LIGHT_TYPE_WORD: Record<LightType, string> = {
  directional: 'directional',
  point: 'point',
  spot: 'spot',
  area: 'broad area',
};

const LIGHT_QUALITY_WORD: Record<LightQuality, string> = {
  hard: 'hard',
  soft: 'soft',
  diffused: 'diffused',
  bounced: 'bounced',
};

const LIGHT_DIR_WORD: Record<LightingDirection, string> = {
  front: 'from the front',
  back: 'from behind',
  side_left: 'from the left',
  side_right: 'from the right',
  top: 'from above',
  bottom: 'from below',
  three_quarter: 'from three-quarter',
};

const GRADING_WORD: Record<GradingLook, string> = {
  natural: 'natural grade',
  teal_orange: 'orange-and-teal grade',
  bleach_bypass: 'bleach-bypass look, desaturated with crushed contrast',
  cross_process: 'cross-processed colors',
  day_for_night: 'day-for-night grade',
  monochrome: 'monochrome',
  sepia: 'sepia toned',
};

const MEDIUM_WORD: Record<TextureMedium, string> = {
  photo: 'photographic',
  film: 'shot on film',
  digital: 'digital capture',
  watercolor: 'watercolor wash',
  oil: 'oil paint texture',
  ink: 'ink wash',
  pencil: 'pencil shading',
  pixel: 'pixel art',
  render_3d: '3D render',
};

/* ── 光照 ─────────────────────────────────────────────────────────────────── */

export function renderLighting(l?: LightingField): string {
  if (l === undefined) return '';
  const parts: string[] = [];

  const key = l.key;
  if (key !== undefined) {
    const quality = key.quality !== undefined ? (LIGHT_QUALITY_WORD[key.quality] ?? '') : '';
    const type = key.type !== undefined ? (LIGHT_TYPE_WORD[key.type] ?? '') : '';
    const dir = key.direction !== undefined ? (LIGHT_DIR_WORD[key.direction] ?? '') : '';
    const head = [quality, type].filter((x) => x !== '').join(' ');
    // 认不出的枚举必须在渲染层被丢弃：h3 的 shot.lighting 不经 coerceDepthFields 归一化，
    // 直接来自模型输出，拼错一个词不能在句子里留出 "key light " 这样的空槽。
    const words = [head !== '' ? `${head} key light` : 'key light', dir].filter((x) => x !== '');
    let line = words.join(' ');
    if (key.color_temp_k !== undefined) line += ` at ${key.color_temp_k}K`;
    if (key.intensity !== undefined) line += `, intensity ${key.intensity.toFixed(2)}`;
    parts.push(line);
  }

  if (l.fill !== undefined) {
    const bits: string[] = [];
    if (l.fill.ratio !== undefined) bits.push(`${l.fill.ratio.toFixed(1).replace(/\.0$/, '')}:1`);
    const dir = l.fill.direction !== undefined ? (LIGHT_DIR_WORD[l.fill.direction] ?? '') : '';
    if (dir !== '') bits.push(dir);
    if (bits.length > 0) parts.push(`fill light ${bits.join(' ')}`);
  }

  if (l.practicals !== undefined && l.practicals.length > 0) {
    parts.push(`practical sources: ${l.practicals.join(', ')}`);
  }
  if (l.atmosphere !== undefined && l.atmosphere !== '') {
    parts.push(`atmosphere: ${l.atmosphere}`);
  }
  return parts.join(', ');
}

/* ── 色板 + 调色 ──────────────────────────────────────────────────────────── */

function swatchList(items: Array<{ name: string; hex?: string }>): string {
  return items.map((s) => (s.hex !== undefined ? `${s.name} (${s.hex})` : s.name)).join(', ');
}

export function renderPalette(p?: PaletteField): string {
  if (p === undefined) return '';
  const parts: string[] = [];
  if (p.dominant !== undefined && p.dominant.length > 0) parts.push(`dominant colors ${swatchList(p.dominant)}`);
  if (p.accent !== undefined && p.accent.length > 0) parts.push(`accented with ${swatchList(p.accent)}`);
  if (p.temperature !== undefined) parts.push(`${p.temperature} color temperature`);
  if (p.grading_look !== undefined) parts.push(GRADING_WORD[p.grading_look]);
  return parts.join(', ');
}

/* ── 镜头 ─────────────────────────────────────────────────────────────────── */

const DOF_WORD: Record<'deep' | 'medium' | 'shallow', string> = {
  deep: 'deep focus',
  medium: 'medium depth of field',
  shallow: 'shallow depth of field',
};

export function renderCamera(c?: CameraField): string {
  if (c === undefined) return '';
  const parts: string[] = [];
  if (c.focal_length_mm !== undefined) parts.push(`${c.focal_length_mm}mm lens`);
  if (c.dof !== undefined) {
    const d = DOF_WORD[c.dof];
    if (d) parts.push(d);
  }
  if (c.bokeh === true) parts.push('prominent bokeh');
  if (c.bokeh === false) parts.push('no bokeh');
  return parts.join(', ');
}

/* ── 构图法则 ─────────────────────────────────────────────────────────────── */

const COMPOSITION_RULE_WORD: Readonly<Record<string, string>> = {
  rule_of_thirds: 'rule-of-thirds composition',
  thirds: 'rule-of-thirds composition',
  centered: 'centered composition',
  symmetry: 'symmetrical composition',
  symmetrical: 'symmetrical composition',
  leading_lines: 'leading-lines composition',
  golden_ratio: 'golden-ratio composition',
  diagonal: 'diagonal composition',
};

/** 构图法则 → 一句话；认不出返回空串（不让拼错的枚举在句子里留空槽）。 */
export function renderCompositionRule(value: string | undefined): string {
  if (!value) return '';
  return COMPOSITION_RULE_WORD[normalizeEnumKey(value)] ?? '';
}

/* ── 成像质感 ─────────────────────────────────────────────────────────────── */
/** 0–1 → 三档措辞。取中值 0.33 / 0.66 而非 0.5，避免 0.5 落在档界上抖动。 */
function levelWord(v: number, low: string, mid: string, high: string): string {
  if (v <= 0) return '';
  if (v < 0.33) return low;
  if (v < 0.66) return mid;
  return high;
}

export function renderTexture(t?: TextureField): string {
  if (t === undefined) return '';
  const parts: string[] = [];
  if (t.medium !== undefined) parts.push(MEDIUM_WORD[t.medium]);
  if (t.grain !== undefined) {
    parts.push(t.grain === 0 ? 'clean, grain-free' : levelWord(t.grain, 'light film grain', 'visible grain', 'heavy grain'));
  }
  if (t.contrast !== undefined) {
    parts.push(t.contrast === 0.5 ? '' : levelWord(t.contrast, 'flat contrast', 'soft contrast', 'high contrast'));
  }
  if (t.saturation !== undefined) {
    parts.push(t.saturation === 0.5 ? '' : levelWord(t.saturation, 'muted colors', '', 'vivid colors'));
  }
  return parts.filter((x) => x !== '').join(', ');
}

/* ── 材质（主体侧） ───────────────────────────────────────────────────────── */

export function renderMaterial(m?: SubjectMaterial): string {
  if (m === undefined) return '';
  const parts: string[] = [];
  if (m.surface !== undefined) parts.push(m.surface);
  if (m.roughness !== undefined) {
    parts.push(m.roughness < 0.33 ? 'glossy' : m.roughness < 0.66 ? 'satin surface' : 'matte surface');
  }
  if (m.metallic !== undefined) {
    parts.push(m.metallic >= 0.5 ? 'metallic sheen' : 'non-metallic');
  }
  return parts.join(', ');
}

/* ── 风格预设解析 ─────────────────────────────────────────────────────────── */

export interface StyleResolution {
  preset?: StylePresetV2;
  /** 可进 style_hints 的片段：预设 fragments.image + freeform（受 cap 限制）。 */
  styleHints: string[];
  /** 预设自带的 negative，进 negative.style 分区。 */
  negativeHints: string[];
  /** 预设 artist_hints，受 preset.artist_max 封顶。 */
  artistHints: string[];
  /** 预设的 art_direction 提示，供 S2 扩写无输入时回退。 */
  artDirection?: StylePresetV2['art_direction_hints'];
  advisories: string[];
}

const RATING_RANK: Record<Rating, number> = { safe: 0, sensitive: 1, explicit: 2 };

/**
 * 把一个 preset_id 解析成可消费的片段。
 *
 * fail-soft 三档：命中 → 用；未命中 → advisory `style_preset_unknown:<id>` 且保留 freeform；
 * rating 越界 → advisory `style_preset_rating_blocked:<id>` 且不消费该预设（freeform 仍保留）。
 * 为什么不 fail-closed：风格是锦上添花项，为它中断整次出稿的代价远高于收益。
 */
export function resolveStyle(
  style: StyleField | undefined,
  presets: readonly StylePresetV2[],
  rating: Rating,
): StyleResolution {
  const advisories: string[] = [];
  const styleHints: string[] = [];
  const negativeHints: string[] = [];
  const artistHints: string[] = [];
  let preset: StylePresetV2 | undefined;

  const freeform = style?.freeform ?? [];
  const cap = style?.preset_id !== undefined ? 1 : 2;
  if (style?.preset_id !== undefined && freeform.length > cap) {
    advisories.push(`style_freeform_capped:${style.preset_id}`);
  }

  if (style?.preset_id !== undefined) {
    const found = presets.find((p) => p.id === style.preset_id);
    if (found === undefined) {
      advisories.push(`style_preset_unknown:${style.preset_id}`);
    } else if (RATING_RANK[found.rating] > RATING_RANK[rating]) {
      // 越界预设不消费：把 explicit 预设的 fragments 塞进 safe 出稿会直接违反分级门
      advisories.push(`style_preset_rating_blocked:${found.id}`);
    } else {
      preset = found;
      if (found.fragments.image !== '') styleHints.push(found.fragments.image);
      negativeHints.push(...found.negative_hints);
      artistHints.push(...found.artist_hints.slice(0, found.artist_max));
    }
  }

  styleHints.push(...freeform.slice(0, cap));
  return {
    ...(preset !== undefined ? { preset } : {}),
    styleHints,
    negativeHints,
    artistHints,
    ...(preset?.art_direction_hints !== undefined ? { artDirection: preset.art_direction_hints } : {}),
    advisories,
  };
}

/* ── 汇总：一次拿到全部可注入文本 ─────────────────────────────────────────── */

export interface DepthRenderOptions {
  /** 是否渲染色板（anima 的 tag 面没有「色板」概念，默认只进 NL）。 */
  includePaletteInTags?: boolean;
}

export interface DepthRender {
  /** 进 NL 的描述句（逗号连接，已过滤空串）。 */
  nl: string;
  /** 进 tag 区的候选（目前只有 style 片段与 artist hints）。 */
  tagCandidates: string[];
  /** 进 negative 分区的候选。 */
  negativeCandidates: string[];
  advisories: string[];
}

export function renderDepth(
  bp: {
    core: { lighting?: LightingField; palette?: PaletteField; texture?: TextureField; style?: StyleField };
    composition: { camera?: CameraField; rule?: string };
    subjects?: Array<{ material?: SubjectMaterial }>;
  },
  presets: readonly StylePresetV2[],
  rating: Rating,
  opts: DepthRenderOptions = {},
): DepthRender {
  const style = resolveStyle(bp.core.style, presets, rating);
  const nlParts = [
    renderLighting(bp.core.lighting),
    opts.includePaletteInTags === true ? '' : renderPalette(bp.core.palette),
    renderCamera(bp.composition.camera),
    renderCompositionRule(bp.composition.rule),
    renderTexture(bp.core.texture),
  ].filter((x) => x !== '');
  for (const s of bp.subjects ?? []) {
    const m = renderMaterial(s.material);
    if (m !== '') nlParts.push(m);
  }
  return {
    nl: nlParts.join(', '),
    tagCandidates: [...style.styleHints, ...style.artistHints],
    negativeCandidates: style.negativeHints,
    advisories: style.advisories,
  };
}

/* ── 镜头字段化（spec 2026-11-30 §2.5）──
 * 景别与机位必须分开存：`ots`/`pov` 属机位不属景别梯级，混进同一张表时
 * 「OTS 是不是比 MCU 大」永远无解。两张表各自按从小到大排。
 */
const SHOT_SIZE_WORD: Readonly<Record<string, string>> = {
  ews: 'extreme wide shot',
  ws: 'wide shot',
  fs: 'full shot',
  mws: 'medium wide shot',
  ms: 'medium shot',
  mcu: 'medium close-up',
  cu: 'close-up',
  ecu: 'extreme close-up',
};

const CAMERA_ANGLE_WORD: Readonly<Record<string, string>> = {
  eye_level: 'eye-level angle',
  high: 'high angle',
  low: 'low angle',
  overhead: "overhead bird's-eye angle",
  dutch: 'dutch angle',
  pov: 'point-of-view framing',
  ots: 'over-the-shoulder framing',
};

const TRANSITION_WORD: Readonly<Record<string, string>> = {
  cut: 'a hard cut',
  dissolve: 'a dissolve',
  fade: 'a fade',
  wipe: 'a wipe',
  none: 'no cut',
};

function normalizeEnumKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/** 景别 → 机位 → 焦段，顺序固定（验收判据 §4.6：景别在前）。 */
export function renderShotFrame(frame: {
  shot_size?: string;
  camera_angle?: string;
  lens?: string | { focal_length_mm?: number };
}): string {
  const parts: string[] = [];
  if (frame.shot_size) {
    const w = SHOT_SIZE_WORD[normalizeEnumKey(frame.shot_size)];
    if (w) parts.push(w);
  }
  if (frame.camera_angle) {
    const w = CAMERA_ANGLE_WORD[normalizeEnumKey(frame.camera_angle)];
    if (w) parts.push(w);
  }
  if (frame.lens !== undefined) {
    if (typeof frame.lens === 'string') {
      const s = frame.lens.trim();
      if (s !== '') parts.push(s);
    } else if (typeof frame.lens.focal_length_mm === 'number' && Number.isFinite(frame.lens.focal_length_mm)) {
      parts.push(`${Math.round(frame.lens.focal_length_mm)}mm lens`);
    }
  }
  return parts.join(', ');
}

/** `transition` 的确定性词面；未指定或认不出返回 undefined（调用方沿用既有切点动词，保证 golden 不变）。 */
export function renderTransition(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return TRANSITION_WORD[normalizeEnumKey(value)];
}
