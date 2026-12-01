/**
 * S3 确定性后处理 + 回退组装（spec 2026-09-17 agentic-pipeline-redesign §7，A6，零 LLM）：
 * assemblePositive/assembleNegative = 成文产物的机器拼装（rating 种子、质量词/分级词模板）；
 * deterministicCompose = 确定性回退 writer——蓝图概念逐个**同步直查 catalog** 取 canonical/alias
 * 作 tag，永不失败（D7：任何情况下不空手出稿）。
 * A1/A6：检索包已废除——unresolved 碎片倾泻 NL 的旧语义一并删除（查不到的概念静默放弃）。
 */
import type { WriterOutput, WriterTag } from '../agents/writer/index.js';
import { extractConcepts } from '../knowledge/retrieval-pack.js';
import { RATING_SEEDS, ANIMA_TAG_BUDGET } from '../audit/policy.js';
import type { SemanticBlueprint } from '../../../kernel/store/blueprint-semantic-schema.js';
import type { DepthRender } from '../../../kernel/store/blueprint-depth.js';

export type Rating = 'safe' | 'sensitive' | 'explicit';

/** 回退 NL 字符预算（positive = tags + nl ≤ 1200，tags 最多 40×~10 chars，NL 留 600） */
export const NL_CHAR_BUDGET = 600;
/** audit P2：回退 tag 字符预算——positive 总长数学保证 ≤ 1200：
 *  rating_explicit(15) + 分隔(', '×2=4) + tags(≤560，tag 间分隔已计入) + nl(≤600) = 1179 */
export const TAG_CHAR_BUDGET = 560;
const MAX_FALLBACK_TAGS = ANIMA_TAG_BUDGET.max;

/**
 * 负面模板（spec §7：quality 系列 + 分级守卫；现行 policy 词表沿用）。
 *
 * 2026-11-30 blueprint-depth-v2：`chromatic aberration` 已移出全局模板——它不属于
 * 「任何图都不要」的硬底线（高质量渲染里它是正常镜头语言），只在风格预设显式要求
 * 抑制时经 `negative.style` 分区进入。全局模板只保留 quality 系列 + 分级守卫。
 */
export const NEGATIVE_TEMPLATE = [
  'worst quality',
  'low quality',
  'score_1',
  'score_2',
  'score_3',
  'artist name',
  'blurry',
  'jpeg artifacts',
  'child',
  'loli',
  'shota',
  'toddler',
  'kid',
  'preteen',
  'extra limbs',
];

export function assemblePositive(out: WriterOutput, rating: Rating): string {
  const parts = [...RATING_SEEDS[rating], ...out.tags.map((t) => t.text)];
  if (out.nl.trim() !== '') parts.push(out.nl.trim());
  return parts.join(', ');
}

/** 负面分区（blueprint-depth-v2 §2.4）：global 硬底线 → style 预设负向 → subject 主体负向 */
export interface NegativeZones {
  /** 蓝图显式请求的全局负向（cap 6）；排在硬底线模板之后、风格负向之前 */
  global?: string[];
  /** 风格预设自带的 negative_hints（cap 4，由 resolveStyle 截断） */
  style?: string[];
  /** 主体侧负向（cap 4） */
  subject?: string[];
}

/**
 * 负面按分区序拼装并全局去重。
 *
 * 为什么分区：全部拍平后「哪些词是底线、哪些是这一张图的风格要求」就不可追溯了；
 * 分区保持来源可见，拼接顺序 global→style→subject 也让底线永远排在最前（模型对前列更敏感）。
 */
export function assembleNegative(out: WriterOutput, zones: NegativeZones = {}): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  const push = (items: readonly string[]): void => {
    for (const n of items) {
      const key = n.trim().toLowerCase();
      if (key === '' || seen.has(key)) continue;
      seen.add(key);
      parts.push(n.trim());
    }
  };
  push(NEGATIVE_TEMPLATE);
  push(zones.global ?? []);
  push(zones.style ?? []);
  push(out.negative);
  push(zones.subject ?? []);
  return parts.join(', ');
}

/** 回退检索缝：同步直查 catalog（canonical/alias 才采纳） */
export interface FallbackHit {
  prompt_form?: string;
  match_type?: string;
  usage_count?: number;
}
export type FallbackSearch = (query: string) => FallbackHit[];

/**
 * 确定性回退组装（D7 fail-open + A6 直查）：蓝图概念逐个同步查 catalog，
 * 只采纳 canonical/alias 命中（fuzzy/semantic 未验证形式不进回退产物）；
 * TAG_CHAR_BUDGET 累计裁剪 + 大小写去重（audit P2）；NL = 构图/光源/氛围模板句
 * （NL_CHAR_BUDGET=600 截断）。**无 unresolved 倾泻**——查不到的概念静默放弃。
 */
export function deterministicCompose(
  bp: SemanticBlueprint,
  search: FallbackSearch,
  depth?: DepthRender,
): WriterOutput {
  const seenForms = new Set<string>();
  const tags: WriterTag[] = [];
  let usedChars = 0;
  for (const { query } of extractConcepts(bp)) {
    if (tags.length >= MAX_FALLBACK_TAGS) break;
    if (query.trim() === '') continue;
    const hit = search(query).find((h) => h.match_type === 'canonical' || h.match_type === 'alias');
    const text = hit?.prompt_form ?? '';
    if (text === '') continue;
    const key = text.trim().toLowerCase();
    if (seenForms.has(key)) continue;
    const cost = (tags.length > 0 ? 2 : 0) + text.length;
    if (usedChars + cost > TAG_CHAR_BUDGET) continue;
    seenForms.add(key);
    tags.push({ text, source_concept: 'fallback.catalog' });
    usedChars += cost;
  }

  const sentences: string[] = [];
  // blueprint-depth-v2：结构化纵深（光照/色板/镜头/质感/材质）排在最前——它比模板句信息密度高，
  // 而 NL 只有 600 字符预算，排在后面会被截掉。
  if (depth !== undefined && depth.nl !== '') sentences.push(`${depth.nl}.`);
  const comp = bp.composition;
  const framingBits = [comp.framing, comp.camera_angle, comp.placement].filter((s) => s.trim() !== '');
  if (framingBits.length > 0) sentences.push(`The scene is ${framingBits.join(', ')}.`);
  if (typeof bp.core.scene.lighting_idea === 'string' && bp.core.scene.lighting_idea.trim() !== '') {
    sentences.push(`${bp.core.scene.lighting_idea}, no silhouette.`);
  }
  if (typeof bp.mood === 'string' && bp.mood.trim() !== '') sentences.push(`${bp.mood}.`);

  // 2026-11-24 根因③：verbatim 约束不经过 catalog——用户原文直接进 tag 区（机审豁免
  // fabricated_tag；同受 TAG_CHAR_BUDGET 约束）。已逐字在场（tag/nl 任一）的不重复。
  const hay = [...tags.map((t) => t.text), sentences.join(' ')].join(' \n ').toLowerCase();
  for (const c of bp.verbatim_constraints ?? []) {
    const cs = c.trim();
    if (cs === '' || hay.includes(cs.toLowerCase())) continue;
    const cost = (tags.length > 0 ? 2 : 0) + cs.length;
    if (usedChars + cost > TAG_CHAR_BUDGET) continue;
    tags.push({ text: cs, source_concept: 'verbatim' });
    usedChars += cost;
  }

  // audit P2（2026-09-17）：NL 总长截到 NL_CHAR_BUDGET(600)——按句保留，超预算句尾截断。
  const nlJoined = sentences.slice(0, 4).join(' ');
  const nl =
    nlJoined.length > NL_CHAR_BUDGET ? `${nlJoined.slice(0, NL_CHAR_BUDGET).replace(/\s+\S*$/, '')}…` : nlJoined;

  return {
    tags,
    nl,
    // style 分区的负向（预设自带）在此并入 blueprint 级负向；分区边界由调用方
    // assembleNegative 的 zones 保留，这里只保证不丢词。
    negative: [...bp.negative_hints, ...(depth?.negativeCandidates ?? [])],
  };
}
