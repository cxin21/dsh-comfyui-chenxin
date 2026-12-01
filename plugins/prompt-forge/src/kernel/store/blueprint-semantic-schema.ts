/**
 * 语义蓝图 v0/v1 schema（spec §3，2026-09-15 管线重设计）：
 * S1 意图蓝图的产出契约——纯英文画面语义，零词表交互（D2）。
 * v1 = v0 + S2 扩写 patch（同型，deepMerge 后结构不变），故单一类型承载。
 */

export interface SemanticSubject {
  id: string;
  count: number;
  identity: string;
  appearance: string;
  pose: string;
  expression: string;
  /** 物质属性（PBR 标量）。与 core.texture 的成像噪声分家：这里是「东西由什么构成」，
   *  那里是「画出来带什么噪点」。两者混成 material: string 会把已经能表达的旋钮重新压平。 */
  material?: SubjectMaterial;
}

/* ── 蓝图纵深 v2（2026-11-30，spec docs/specs/2026-11-30-blueprint-depth-v2.md §2.1）──
 * 全部 optional。缺省 = 模型没提到（writer 自由发挥）；null = 显式请求不要这一项；
 * 空串视为未指定（Character Card V2 先例：空值语义必须与缺省区分开）。
 */

export type LightType = 'directional' | 'point' | 'spot' | 'area';
export type LightQuality = 'hard' | 'soft' | 'diffused' | 'bounced';
export type LightingDirection = 'front' | 'back' | 'side_left' | 'side_right' | 'top' | 'bottom' | 'three_quarter';
export type GradingLook =
  | 'natural'
  | 'teal_orange'
  | 'bleach_bypass'
  | 'cross_process'
  | 'day_for_night'
  | 'monochrome'
  | 'sepia';
export type TextureMedium = 'photo' | 'film' | 'digital' | 'watercolor' | 'oil' | 'ink' | 'pencil' | 'pixel' | 'render_3d';
export type AspectRatio = '1:1' | '4:3' | '3:2' | '16:9' | '21:9' | '2:3' | '3:4' | '9:16';

export interface LightKey {
  type?: LightType;
  direction?: LightingDirection;
  quality?: LightQuality;
  /** 2000–10000 K。与 color name 分开存：Kelvin 是可计算量，颜色名不可。 */
  color_temp_k?: number;
  /** 0–1 归一化强度。 */
  intensity?: number;
}

export interface LightingField {
  key?: LightKey;
  fill?: { ratio?: number; direction?: LightingDirection };
  practicals?: string[];
  atmosphere?: string;
}

export interface ColorSwatch {
  name: string;
  /** #rrggbb；缺省时只保留色名（Ranni 消融：色名 < 索引 < 索引+RGB，有 RGB 更好）。 */
  hex?: string;
}

export interface PaletteField {
  dominant?: ColorSwatch[];
  accent?: ColorSwatch[];
  temperature?: 'warm' | 'neutral' | 'cool';
  grading_look?: GradingLook;
}

export interface TextureField {
  medium?: TextureMedium;
  grain?: number;
  contrast?: number;
  saturation?: number;
}

export interface CameraField {
  focal_length_mm?: number;
  dof?: 'deep' | 'medium' | 'shallow';
  bokeh?: boolean;
}

export interface SubjectMaterial {
  surface?: string;
  roughness?: number;
  metallic?: number;
}

export interface CompositionAnchor {
  subject_id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StyleField {
  /** 风格预设 id（assets/style-presets/*.json）。命中即消费该预设，未命中 fail-soft。 */
  preset_id?: string;
  /** 0–1000，默认 100（对齐 Midjourney --sw 同量纲）。仅作元数据记录，不折算成 tag 权重。 */
  weight?: number;
  /** 自由文本风格词。preset_id 存在时 cap 降到 1（MJ 官方：风格 id 与自由文本风格词互斥）。 */
  freeform?: string[];
}

export interface NegativeField {
  global?: string[];
  style?: string[];
  subject?: string[];
}

export interface SemanticBlueprint {
  schema_version: 1;
  media: 'image';
  core: {
    concept: string;
    scene: { environment: string; time_of_day: string; weather: string; lighting_idea: string };
    style_hints: string[];
    /** 结构化风格（v2）。style_hints 保留为 legacy 通道，两者可并存。 */
    style?: StyleField;
    /** 结构化光照（v2）。lighting_idea 是单串老通道，两者可并存。 */
    lighting?: LightingField;
    palette?: PaletteField;
    texture?: TextureField;
  };
  subjects: SemanticSubject[];
  composition: { framing: string; camera_angle: string; placement: string; camera?: CameraField; anchors?: CompositionAnchor[]; rule?: string };
  mood: string;
  negative_hints: string[];
  /** negative 三分区（v2）。与 negative_hints 并存：后者视为 subject 分区。 */
  negative?: NegativeField;
  aspect_ratio?: AspectRatio;
  /**
   * verbatim 约束（2026-11-24 根因③修复）：必须逐字出现在最终产物中的用户原文片段
   * （引号短语 / 命名标识如 ChenXin-01）。由编排层从用户 input 确定性提取后注入；
   * writer prompt / deterministicCompose / 机审 verbatim_constraint_missing 三处消费。
   * 蓝图 tag 形态扫描（tag_in_blueprint）与本字段无关——扫描时会跳过此键。
   */
  verbatim_constraints?: string[];
}

export type ValidateResult = { ok: true; bp: SemanticBlueprint; missing: string[] } | { ok: false; error: string };

function isStr(x: unknown): x is string {
  return typeof x === 'string';
}

/**
 * tag 形态判定（spec §3 D3）：snake_case / 1girl 类计数锚 / @artist / score_N。
 * 用于 S1/S2 输出的零词表契约机检（tag_in_blueprint）。
 */
export const TAG_FORM_RE =
  /(^|[\s,;])(\d+\+?(?:girls|boys|girl|boy|other|others)(?=$|[\s,;])|[a-z]+_[a-z]+|@[a-z0-9_]+|score_\d+)/i;

export function detectTagForm(text: string): boolean {
  return TAG_FORM_RE.test(text);
}

/**
 * 2026-12-01 I2 类型分派校验（第一性原理不变式 2）：tag 形态扫描不得对枚举叶子开火。
 *
 * 背景：TAG_FORM_RE 的 `[a-z]+_[a-z]+` 分支会把**合法** snake_case 枚举值
 * （teal_orange / side_left / three_quarter / day_for_night / bleach_bypass /
 * cross_process / render_3d / rule_of_thirds …）误判成 tag 形态，整份蓝图被判死。
 * 这些叶子已由上方的枚举表（normEnum fail-soft）保证合法——合法性无需词表复检，
 * 扫描器按字段类型分派：枚举叶子跳过，自由文本叶子照扫。
 *
 * 维护契约：给蓝图新增「受控词表叶子」时必须同步此集合；新增自由文本叶子不收。
 */
export const ENUM_LEAF_KEYS: ReadonlySet<string> = new Set([
  'direction', // lighting key/fill/rim direction
  'type', // lighting key/fill/rim type
  'quality', // lighting quality
  'temperature', // palette temperature
  'grading_look', // palette grading look
  'medium', // texture medium
  'dof', // camera depth of field
  'rule', // composition rule（自由短语归一成 snake_case，下游 renderDepth fail-soft 消费）
  'aspect_ratio', // camera aspect ratio
  'media', // blueprint expected media
  'schema_version', // schema 版本号（'1'）
  'preset_id', // style preset id
]);

export function isEnumLeafPath(path: string): boolean {
  const last = path.split('.').pop() ?? '';
  return ENUM_LEAF_KEYS.has(last);
}

function isPlainObjectShallow(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/* ── 蓝图纵深 v2 的确定性归一化（fail-soft：非法值删掉，不 throw）────────────────
 * 为什么删而不是报错：这九个字段全部 optional，S1/S2 由 LLM 产出，枚举拼错是常态。
 * 一个拼错的 grading_look 不该让整份蓝图 fail-closed——那是把「表达力增强」变成「更容易整体失败」。
 * 语义垃圾（core.concept 空、subjects 非数组）仍在主校验里 fail-closed，那才是真垃圾。
 */

const LIGHT_TYPES: readonly LightType[] = ['directional', 'point', 'spot', 'area'];
const LIGHT_QUALITIES: readonly LightQuality[] = ['hard', 'soft', 'diffused', 'bounced'];
const LIGHT_DIRECTIONS: readonly LightingDirection[] = [
  'front', 'back', 'side_left', 'side_right', 'top', 'bottom', 'three_quarter',
];
const GRADING_LOOKS: readonly GradingLook[] = [
  'natural', 'teal_orange', 'bleach_bypass', 'cross_process', 'day_for_night', 'monochrome', 'sepia',
];
const TEXTURE_MEDIA: readonly TextureMedium[] = [
  'photo', 'film', 'digital', 'watercolor', 'oil', 'ink', 'pencil', 'pixel', 'render_3d',
];
const ASPECT_RATIOS: readonly AspectRatio[] = ['1:1', '4:3', '3:2', '16:9', '21:9', '2:3', '3:4', '9:16'];
const DOF_VALUES = ['deep', 'medium', 'shallow'] as const;

/** 枚举归一化：小写、空格/连字符→下划线，再查表。不在表里返回 undefined（调用方删键）。 */
function normEnum<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  if (typeof v !== 'string') return undefined;
  const key = v.trim().toLowerCase().replace(/[\s-]+/g, '_') as T;
  return allowed.includes(key) ? key : undefined;
}

/** 数值归一化：非有限数 → undefined；否则夹到 [lo, hi]。 */
function normNum(v: unknown, lo: number, hi: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.min(hi, Math.max(lo, v));
}

/** 字符串数组归一化：过滤非字符串、trim、去空、去重、截断。 */
function normStrings(v: unknown, cap: number): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (typeof item !== 'string') continue;
    const s = item.trim();
    if (s === '') continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= cap) break;
  }
  return out.length > 0 ? out : undefined;
}

function normSwatches(v: unknown, cap: number): ColorSwatch[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ColorSwatch[] = [];
  for (const item of v) {
    if (!isPlainObjectShallow(item)) continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (name === '') continue;
    const hexRaw = typeof item.hex === 'string' ? item.hex.trim() : '';
    const hex = /^#[0-9a-fA-F]{6}$/.test(hexRaw) ? hexRaw.toLowerCase() : undefined;
    out.push(hex === undefined ? { name } : { name, hex });
    if (out.length >= cap) break;
  }
  return out.length > 0 ? out : undefined;
}

function coerceLighting(raw: unknown): LightingField | undefined {
  if (!isPlainObjectShallow(raw)) return undefined;
  const out: LightingField = {};
  if (isPlainObjectShallow(raw.key)) {
    const k: LightKey = {};
    const type = normEnum(raw.key.type, LIGHT_TYPES);
    if (type !== undefined) k.type = type;
    const direction = normEnum(raw.key.direction, LIGHT_DIRECTIONS);
    if (direction !== undefined) k.direction = direction;
    const quality = normEnum(raw.key.quality, LIGHT_QUALITIES);
    if (quality !== undefined) k.quality = quality;
    const temp = normNum(raw.key.color_temp_k, 2000, 10000);
    if (temp !== undefined) k.color_temp_k = Math.round(temp);
    const intensity = normNum(raw.key.intensity, 0, 1);
    if (intensity !== undefined) k.intensity = intensity;
    if (Object.keys(k).length > 0) out.key = k;
  }
  if (isPlainObjectShallow(raw.fill)) {
    const f: { ratio?: number; direction?: LightingDirection } = {};
    const ratio = normNum(raw.fill.ratio, 1, 64);
    if (ratio !== undefined) f.ratio = ratio;
    const direction = normEnum(raw.fill.direction, LIGHT_DIRECTIONS);
    if (direction !== undefined) f.direction = direction;
    if (Object.keys(f).length > 0) out.fill = f;
  }
  const practicals = normStrings(raw.practicals, 4);
  if (practicals !== undefined) out.practicals = practicals;
  if (typeof raw.atmosphere === 'string' && raw.atmosphere.trim() !== '') out.atmosphere = raw.atmosphere.trim();
  return Object.keys(out).length > 0 ? out : undefined;
}

function coercePalette(raw: unknown): PaletteField | undefined {
  if (!isPlainObjectShallow(raw)) return undefined;
  const out: PaletteField = {};
  const dominant = normSwatches(raw.dominant, 3);
  if (dominant !== undefined) out.dominant = dominant;
  const accent = normSwatches(raw.accent, 2);
  if (accent !== undefined) out.accent = accent;
  const temperature = normEnum(raw.temperature, ['warm', 'neutral', 'cool'] as const);
  if (temperature !== undefined) out.temperature = temperature;
  const look = normEnum(raw.grading_look, GRADING_LOOKS);
  if (look !== undefined) out.grading_look = look;
  return Object.keys(out).length > 0 ? out : undefined;
}

function coerceTexture(raw: unknown): TextureField | undefined {
  if (!isPlainObjectShallow(raw)) return undefined;
  const out: TextureField = {};
  const medium = normEnum(raw.medium, TEXTURE_MEDIA);
  if (medium !== undefined) out.medium = medium;
  const grain = normNum(raw.grain, 0, 1);
  if (grain !== undefined) out.grain = grain;
  const contrast = normNum(raw.contrast, 0, 1);
  if (contrast !== undefined) out.contrast = contrast;
  const saturation = normNum(raw.saturation, 0, 1);
  if (saturation !== undefined) out.saturation = saturation;
  return Object.keys(out).length > 0 ? out : undefined;
}

function coerceCamera(raw: unknown): CameraField | undefined {
  if (!isPlainObjectShallow(raw)) return undefined;
  const out: CameraField = {};
  const focal = normNum(raw.focal_length_mm, 8, 400);
  if (focal !== undefined) out.focal_length_mm = Math.round(focal);
  const dof = normEnum(raw.dof, DOF_VALUES);
  if (dof !== undefined) out.dof = dof;
  if (typeof raw.bokeh === 'boolean') out.bokeh = raw.bokeh;
  return Object.keys(out).length > 0 ? out : undefined;
}

function coerceStyle(raw: unknown): StyleField | undefined {
  if (!isPlainObjectShallow(raw)) return undefined;
  const out: StyleField = {};
  if (typeof raw.preset_id === 'string' && raw.preset_id.trim() !== '') out.preset_id = raw.preset_id.trim();
  const weight = normNum(raw.weight, 0, 1000);
  if (weight !== undefined) out.weight = Math.round(weight);
  const freeform = normStrings(raw.freeform, 2);
  if (freeform !== undefined) out.freeform = freeform.slice(0, out.preset_id !== undefined ? 1 : 2);
  return Object.keys(out).length > 0 ? out : undefined;
}

function coerceNegative(raw: unknown): NegativeField | undefined {
  if (!isPlainObjectShallow(raw)) return undefined;
  const out: NegativeField = {};
  const global = normStrings(raw.global, 6);
  if (global !== undefined) out.global = global;
  const style = normStrings(raw.style, 4);
  if (style !== undefined) out.style = style;
  const subject = normStrings(raw.subject, 4);
  if (subject !== undefined) out.subject = subject;
  return Object.keys(out).length > 0 ? out : undefined;
}

function coerceAnchors(raw: unknown): CompositionAnchor[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CompositionAnchor[] = [];
  for (const item of raw) {
    if (!isPlainObjectShallow(item)) continue;
    if (typeof item.subject_id !== 'string' || item.subject_id.trim() === '') continue;
    const x = normNum(item.x, 0, 1);
    const y = normNum(item.y, 0, 1);
    const w = normNum(item.w, 0, 1);
    const h = normNum(item.h, 0, 1);
    if (x === undefined || y === undefined || w === undefined || h === undefined) continue;
    out.push({ subject_id: item.subject_id.trim(), x, y, w, h });
    if (out.length >= 6) break;
  }
  return out.length > 0 ? out : undefined;
}

function coerceMaterial(raw: unknown): SubjectMaterial | undefined {
  if (!isPlainObjectShallow(raw)) return undefined;
  const out: SubjectMaterial = {};
  if (typeof raw.surface === 'string' && raw.surface.trim() !== '') out.surface = raw.surface.trim();
  const roughness = normNum(raw.roughness, 0, 1);
  if (roughness !== undefined) out.roughness = roughness;
  const metallic = normNum(raw.metallic, 0, 1);
  if (metallic !== undefined) out.metallic = metallic;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 就地归一化 v2 字段；任何非法值直接删键（见上方 fail-soft 理由）。 */
function coerceDepthFields(bp: Record<string, unknown>, c: Record<string, unknown>, cm: Record<string, unknown>): void {
  const style = coerceStyle(c.style);
  if (style === undefined) delete c.style;
  else c.style = style;

  const lighting = coerceLighting(c.lighting);
  if (lighting === undefined) delete c.lighting;
  else c.lighting = lighting;

  const palette = coercePalette(c.palette);
  if (palette === undefined) delete c.palette;
  else c.palette = palette;

  const texture = coerceTexture(c.texture);
  if (texture === undefined) delete c.texture;
  else c.texture = texture;

  const camera = coerceCamera(cm.camera);
  if (camera === undefined) delete cm.camera;
  else cm.camera = camera;

  const anchors = coerceAnchors(cm.anchors);
  if (anchors === undefined) delete cm.anchors;
  else cm.anchors = anchors;

  // 构图法则：自由短语归一成枚举键（rule of thirds → rule_of_thirds），认不出就删键。
  if (typeof cm.rule === 'string' && cm.rule.trim() !== '') {
    cm.rule = cm.rule.trim().toLowerCase().replace(/[\s-]+/g, '_');
  } else {
    delete cm.rule;
  }

  const negative = coerceNegative(bp.negative);
  if (negative === undefined) delete bp.negative;
  else bp.negative = negative;

  const ratio = normEnum(bp.aspect_ratio, ASPECT_RATIOS);
  if (ratio === undefined) delete bp.aspect_ratio;
  else bp.aspect_ratio = ratio;

  for (const s of (bp.subjects as Record<string, unknown>[]) ?? []) {
    if (!isPlainObjectShallow(s)) continue;
    const material = coerceMaterial(s.material);
    if (material === undefined) delete s.material;
    else s.material = material;
  }
}

export function validateSemanticBlueprint(raw: unknown): ValidateResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'blueprint must be a JSON object' };
  }
  const bp = raw as Record<string, unknown>;
  // ── envelope 形状漂移归一化（2026-09-16 活跑两轮实证：LLM 产出 schema_version/media 缺失、
  // subjects 为对象或缺省——envelope 形状漂移用确定性 coercion 容忍并记录，语义垃圾仍 fail-closed）──
  if (bp.schema_version === undefined) bp.schema_version = 1;
  else if (bp.schema_version === '1' || bp.schema_version === 1.0) bp.schema_version = 1;
  if (bp.media === undefined || bp.media === '') bp.media = 'image';
  if (bp.subjects === undefined || bp.subjects === null) bp.subjects = [];
  else if (isPlainObjectShallow(bp.subjects)) bp.subjects = Object.values(bp.subjects);
  if (bp.mood === undefined) bp.mood = '';
  if (bp.negative_hints === undefined) bp.negative_hints = [];
  // verbatim_constraints：漂移归一化——非字符串项过滤、截断到 8 条 × 120 字符
  if (bp.verbatim_constraints === undefined || !Array.isArray(bp.verbatim_constraints)) {
    bp.verbatim_constraints = [];
  } else {
    bp.verbatim_constraints = (bp.verbatim_constraints as unknown[])
      .filter((x): x is string => isStr(x))
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 120)
      .slice(0, 8);
  }
  if (bp.core === undefined || bp.core === null) return { ok: false, error: 'core missing' };

  if (bp.schema_version !== 1) return { ok: false, error: 'schema_version must be 1' };
  if (bp.media !== 'image') return { ok: false, error: `media must be "image", got ${JSON.stringify(bp.media)}` };

  const core = bp.core;
  if (core === null || typeof core !== 'object') return { ok: false, error: 'core missing' };
  const c = core as Record<string, unknown>;
  if (!isStr(c.concept) || c.concept.trim() === '') return { ok: false, error: 'core.concept missing/empty' };
  const scene = c.scene;
  if (scene === null || typeof scene !== 'object') return { ok: false, error: 'core.scene missing' };
  const sc = scene as Record<string, unknown>;
  for (const k of ['environment', 'time_of_day', 'weather', 'lighting_idea'] as const) {
    if (!isStr(sc[k])) sc[k] = ''; // scene 子字段缺省为空串（记录供下游）
  }
  if (c.style_hints !== undefined && (!Array.isArray(c.style_hints) || c.style_hints.some((x) => !isStr(x)))) {
    return { ok: false, error: 'core.style_hints must be string[]' };
  }

  if (!Array.isArray(bp.subjects)) {
    return { ok: false, error: 'subjects must be array' };
    // 纯场景输入（c14）允许空 subjects——空数组记 missing advisory，不算错误（spec §3 字段契约 + golden c14）
  }
  const ids = new Set<string>();
  for (const [si, s] of (bp.subjects as Record<string, unknown>[]).entries()) {
    if (s === null || typeof s !== 'object') return { ok: false, error: 'subject must be object' };
    if (!isStr(s.id) || (s.id as string).trim() === '') s.id = `S${si + 1}`; // 漂移归一化：缺 id 自动编号
    for (const k of ['identity', 'appearance', 'pose', 'expression'] as const) {
      if (!isStr(s[k])) s[k] = ''; // 漂移归一化：缺字段补空串（missing advisory 面覆盖语义缺失）
    }
    if (typeof s.count !== 'number' || !Number.isInteger(s.count) || (s.count as number) < 1) s.count = 1;
    if (ids.has(s.id as string)) return { ok: false, error: `duplicate subject id: ${s.id}` };
    ids.add(s.id as string);
  }

  const comp = bp.composition;
  if (comp === null || typeof comp !== 'object') return { ok: false, error: 'composition missing' };
  const cm = comp as Record<string, unknown>;
  for (const k of ['framing', 'camera_angle', 'placement'] as const) {
    if (!isStr(cm[k])) cm[k] = ''; // 漂移归一化：缺字段补空串
  }
  if (!isStr(bp.mood) && bp.mood !== undefined) return { ok: false, error: 'mood must be string' };
  if (
    bp.negative_hints !== undefined &&
    (!Array.isArray(bp.negative_hints) || (bp.negative_hints as unknown[]).some((x) => !isStr(x)))
  ) {
    return { ok: false, error: 'negative_hints must be string[]' };
  }

  // 蓝图纵深 v2：九组 optional 字段的确定性归一化（fail-soft，非法值删键）
  coerceDepthFields(bp, c, cm);

  // 缺省 advisory 面（非错误）：mood/style_hints 可为空串/空数组——记录供下游推荐先验
  const missing: string[] = [];  if (!isStr(bp.mood) || (bp.mood as string).trim() === '') missing.push('mood');
  if (!Array.isArray(c.style_hints) || (c.style_hints as string[]).length === 0) missing.push('core.style_hints');
  if (!Array.isArray(bp.subjects) || bp.subjects.length === 0) missing.push('subjects');
  return { ok: true, bp: bp as unknown as SemanticBlueprint, missing };
}
