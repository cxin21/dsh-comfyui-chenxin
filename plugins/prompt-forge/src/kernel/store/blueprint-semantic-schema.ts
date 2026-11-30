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
}

export interface SemanticBlueprint {
  schema_version: 1;
  media: 'image';
  core: {
    concept: string;
    scene: { environment: string; time_of_day: string; weather: string; lighting_idea: string };
    style_hints: string[];
  };
  subjects: SemanticSubject[];
  composition: { framing: string; camera_angle: string; placement: string };
  mood: string;
  negative_hints: string[];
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

function isPlainObjectShallow(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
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

  // 缺省 advisory 面（非错误）：mood/style_hints 可为空串/空数组——记录供下游推荐先验
  const missing: string[] = [];
  if (!isStr(bp.mood) || (bp.mood as string).trim() === '') missing.push('mood');
  if (!Array.isArray(c.style_hints) || (c.style_hints as string[]).length === 0) missing.push('core.style_hints');
  if (!Array.isArray(bp.subjects) || bp.subjects.length === 0) missing.push('subjects');
  return { ok: true, bp: bp as unknown as SemanticBlueprint, missing };
}
