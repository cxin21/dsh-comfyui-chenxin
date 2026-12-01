/**
 * Anima 编译/审计/关系覆盖 TS 归化（P2 核心）。
 * 逐函数对照：composition.py / grounding.py / output.py / inspection.py / types.py（facets.normalize 经 anima-catalog）。
 * A14 修正：canonical/alias → 直用 catalog.prompt_form；fuzzy/miss → 保留原文 + catalog_miss advisory/assumption（不自动替换）。
 */
import { SLOT_ORDER } from './slots.js';
import { tokensCoveredBy, tokensOf } from '../../../kernel/tokens.js';
import {
  normalizeTag,
  searchCatalogSync,

  queryCatalogInternal,
  type CatalogHit,
} from '../knowledge/catalog.js';
import { registerDialect } from '../../../kernel/dialect/registry.js';
import type { DialectContract } from '../../../kernel/dialect/contract.js';
import { ANIMA_PERSONA, ANIMA_SCHEMA } from '../agents/author/personas.js';
// M5-T2（D1/Q3 裁定）：ANIMA 蓝图 persona/schema 落 blueprint/analyzer.ts（与 BLUEPRINT_* 同居）；
// analyzer 不回 import dialect → 无环
import { ANIMA_BLUEPRINT_PERSONA, ANIMA_BLUEPRINT_SCHEMA } from '../../../kernel/store/blueprint-analyzer.js';
import { ANIMA_RUBRIC } from '../rubric.js';
import type { AuditGate, Rating } from '../../../kernel/types.js';
import { RATING_ORDER } from '../../../kernel/types.js';
import { EXPLICIT_MARKERS as EXPLICIT_SAFETY_MARKERS } from '../../../kernel/safety/rating.js';
import { resolveEffectiveRating } from '../../../kernel/safety/rating.js';
import { RATING_SEEDS, RATING_NEGATIVE_ADDITIONS, ANIMA_TAG_BUDGET } from '../audit/policy.js';
import { checkBoundaries } from '../../../kernel/safety/boundaries.js';
import { detectAestheticGates } from '../audit/aesthetics.js';

/** types.py EXPLICIT_SAFETY_MARKERS 逐字——M1 平移至 safety/rating.ts（spec §5.2）；此处再导出保持原位引用不断 */
export { EXPLICIT_MARKERS as EXPLICIT_SAFETY_MARKERS } from '../../../kernel/safety/rating.js';

export interface AnimaSlots {
  count_gender?: string[];
  character?: string[];
  /** B8（外部基准 2026-09）：画师槽——存裸名（rella），grounding 命中后经 prompt_form 升级为 @rella 规范形；未命中保留原文 + catalog_miss advisory */
  artist?: string[];
  appearance?: string[];
  clothing?: string[];
  pose_action?: string[];
  expression?: string[];
  camera?: string[];
  scene?: string[];
  detail_mood?: string[];
  narrative?: string;
  /** spec §5.1/§5.3：内容分级槽（Task 7/14 确定性写入，LLM 产物不可信于安全数据）；优先级高于 explicit 布尔 */
  rating?: Rating;
  explicit?: boolean;
  /** 扩展（brief 接口之外的官方 brief 字段） */
  qualityPrefix?: boolean;
  exclusions?: string[];
  subject?: string;
}

export interface CompileAnimaOptions {
  variant?: 'base' | 'aesthetic' | 'turbo';
  search?: (tag: string) => CatalogHit[];
  /** C（Round 8 T2Q）：narrative 质量检查出口——true=跳过 NL 质量检查强制纳入（F1 去重仍生效）；
   *  false/缺省=条件纳入：narrative 通过确定性 NL 质量检查（checkNarrativeQuality：2-4 句英文、
   *  非 tag 罗列）才作为 NL 场景块进 positive，否则排除 + `narrative_excluded:<原因>` advisory */
  allowNarrative?: boolean;
  /** P2'（2026-09-12 DanbooruSearch 式证据流）：true = 内容槽（appearance/clothing/pose_action/
   *  scene/detail_mood）的 miss 片段落不到 exact 形式 → 删除该 tag（概念由 narrative 承载，
   *  advisory `catalog_miss_dropped:*`）。身份/结构槽（count_gender/character/artist/camera/
   *  expression）与 CJK 片段永不删。缺省 false = 历史行为（miss 原文保留，交由 judge/修复轮）。
   *  生产管线（registerAnimaDialect.compile）显式开启；单测/直调缺省关闭。 */
  dropUnresolvedMiss?: boolean;
}

export interface CompileAnimaResult {
  positive: string;
  negative: string;
  notes: string[];
  assumptions: string[];
  /** G2：author 载荷投影（segments/phase_status/metadata 为附加投影，positive/negative 逐字节不变） */
  segments: AnimaSegment[];
  phase_status: {
    policy: 'PASS';
    grounding: 'PASS' | 'ADVISORY';
    composition: 'PASS';
    inspection: 'PASS' | 'ADVISORY';
  };
  metadata: { variant: string; subject?: string };
  /** F2（三期 Task 1）：canonical 候选自动采纳的替换对（`原片段→新tag`）；无替换为空 */
  substitutions: string[];
  /** F2：替换计数（observability.corrections 的来源） */
  corrections: number;
  /** F5（三期 Task 4）：catalog 后处理耗时 ms（R7-T2 起窗口含第二轮 narrative 去重，纯可观测） */
  catalogMs: number;
}

/** G2：segment 溯源条目（对照 cli.py _segments_payload） */
export interface AnimaSegment {
  segment_id: string;
  text: string;
  channel: 'positive' | 'negative';
  origin: 'policy' | 'grounded' | 'user-fuzzy' | 'narrative' | 'exclusion';
  priority: number;
  slot: string | null;
  citation: AnimaCitation | null;
}

export interface AnimaCitation {
  text: string;
  record_id: string | null;
  canonical: string | null;
  prompt_form: string | null;
  source: string | null;
  match_type: 'canonical' | 'alias' | 'fuzzy' | 'miss';
}

const GROUNDED = new Set(['canonical', 'alias']);

/** G2：citations.source 溯源（实测真库 schema：sources 无 value 列；golden 的 source 字符串即
 *  sources.source_id 本身（如 `gelbooru_canonical:4dd8…`），records.source_ids 是 JSON 数组字符串，
 *  故经 json_each 展开 join。查询失败/无行 → null（不阻断编译）。 */
const SOURCE_SQL =
  'SELECT s.source_id AS value FROM sources s JOIN records r ON r.record_id=? JOIN json_each(r.source_ids) je ON je.value=s.source_id LIMIT 1';

function lookupSource(recordId: string): string | null {
  try {
    const rows = queryCatalogInternal(SOURCE_SQL, [recordId]) as Array<{ value?: string }>;
    return rows[0]?.value ?? null;
  } catch {
    return null;
  }
}

interface Policy {
  variant: string;
  mandatoryPositive: string[];
  mandatoryNegative: string[];
  // safetySeed 已移除（M1 Task 8，spec §5.3）：分级种子由 safety/rating.ts RATING_SEEDS 驱动（3b）
}

/** types.py ModelPolicy.for_variant 移植（variant 策略表） */
const POLICIES: Record<string, Policy> = {
  base: {
    variant: 'base',
    mandatoryPositive: ['masterpiece', 'best quality', 'score_7'],
    // Round 8 T2Q（B）：官方负向模板（base 默认）——worst/low quality + score_1..3 + 四项官方补充
    // （artist name/blurry/jpeg artifacts/chromatic aberration）。aesthetic/turbo 维持轻量负向不变。
    mandatoryNegative: [
      'worst quality',
      'low quality',
      'score_1',
      'score_2',
      'score_3',
      'artist name',
      'blurry',
      'jpeg artifacts',
      'chromatic aberration',
    ],
  },
  aesthetic: {
    variant: 'aesthetic',
    mandatoryPositive: ['masterpiece', 'best quality'],
    mandatoryNegative: ['worst quality', 'low quality'],
  },
  turbo: {
    variant: 'turbo',
    mandatoryPositive: ['masterpiece', 'best quality'],
    mandatoryNegative: ['worst quality', 'low quality'],
  },
};

/** repair r3（TR8-1 残缝审计，captain 分支③）：档位取高——装配档位（3b 已按原始 slots 提交种子到
 *  文本）与重算档位（effectiveSlots 视图，生产丢弃/F2 采纳可能移除升档词）取 RATING_ORDER 高者。
 *  终检档位恒 ≥ 装配档位：种子与终检同源，minor gate 不因升档词被移除而逃逸。 */
function maxTier(a?: Rating, b?: Rating): Rating | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return RATING_ORDER.indexOf(a) >= RATING_ORDER.indexOf(b) ? a : b;
}

/** types.py is_explicit_request 移植 */
export function isExplicitRequest(slots: AnimaSlots): boolean {
  if (slots.explicit === true) return true;
  const pieces: string[] = [slots.subject ?? '', slots.narrative ?? ''];
  for (const key of SLOT_ORDER) {
    pieces.push(...(slotOf(slots, key) ?? []).map((t) => String(t)));
  }
  pieces.push(...(slots.exclusions ?? []).map((e) => String(e)));
  const corpus = pieces.join(' ').toLowerCase();
  return EXPLICIT_SAFETY_MARKERS.some((m) => corpus.includes(m));
}

export function slotOf(slots: AnimaSlots, key: string): string[] | undefined {
  return (slots as Record<string, string[] | undefined>)[key];
}

/** F4（三期 Task 3）：CJK 泄漏判定（inspectAnima gate 与 T2Q narrative NL 检查共用同一 regex）：
 *  CJK 统一表意文字（含扩展A/兼容）连续 ≥2 字符为一段（单字符放宽防误报，如型号「R2」相邻数字）；
 *  假名（平/片/半角片）≥1 即触发（孤假名在英文 prompt 中只可能是泄漏，无合法 tag 形态）。
 *  共享正则以 containsCjk 的非全局克隆消费（规避 /g lastIndex 状态残留）。 */
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]{2,}|[\u3040-\u30ff\uff66-\uff9f]+/g;

/** T2Q（C 检查②）：文本是否含 CJK——复用 F4 判定（非全局克隆，无状态副作用） */
function containsCjk(text: string): boolean {
  return new RegExp(CJK_RE.source).test(text);
}

/** F1：narrative 按句切分（。！？!? 恒切；`.` 仅在前后不均为数字时切——小数 1.5 不切分，`\.\d`
 *  作为片段内字符被消耗，可跨小数继续匹配），句末标点保留在前句尾部；空串/纯标点片段剔除；
 *  无标点尾片段由第二分支保留（不静默丢弃） */
function splitSentences(text: string): string[] {
  return (text.match(/(?:[^。！？.!?]|\.\d)*(?:[。！？!?]+|(?<!\d)\.(?!\d))+|(?:[^。！？.!?]|\.\d)+/g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
}

/** C（Round 8 T2Q）：narrative 确定性 NL 质量检查（零 LLM）——全部通过返回 null（作为 NL 场景块
 *  纳入 positive），否则返回排除原因码（advisory `narrative_excluded:<原因>`）。检查项与顺序
 *  （brief 逐字）：①句子数 2-4（按 。！？.!? 切分，与 F1 去重同 util）②全英文（无 CJK，复用 F4
 *  判定）③无逗号 tag 罗列形态（逗号数 > 句子数 → 视为 tag 串）。 */
function checkNarrativeQuality(text: string): string | null {
  const sentences = splitSentences(text);
  if (sentences.length < 2 || sentences.length > 4) return `sentence_count:${sentences.length}`;
  if (containsCjk(text)) return 'cjk';
  const commas = (text.match(/[,，]/g) ?? []).length;
  if (commas > sentences.length) return `tag_list:${commas}commas/${sentences.length}sentences`;
  return null;
}

/** C（Round 8 T2Q）：narrative 是否参与装配/计入 contentCount（与 compile 行为一致——纳入才计 1：
 *  allowNarrative=true 强制纳入，或条件纳入路径下质量检查通过；空白 narrative 不计） */
function narrativeIncluded(slots: AnimaSlots, allowNarrative?: boolean): boolean {
  const text = slots.narrative?.trim() ?? '';
  if (!text) return false;
  return allowNarrative === true || checkNarrativeQuality(text) === null;
}

/** F1 fix1（review Important-1）：去重入口剥离已知叙述前缀（确定性正常化，零 LLM）——
 *  一期真实数据形状 `Scene details: …` 的 scene/details 词元会污染覆盖判定，使去重永不触发 */
const NARRATIVE_PREFIX_RE = /^(?:scene\s+details|scene)\s*:\s*/i;

function stripNarrativePrefix(s: string): string {
  return s.replace(NARRATIVE_PREFIX_RE, '');
}

/** F1：切分后句子重拼接——拉丁句末标点后接拉丁/数字开头时补一个空格，CJK 相邻不加空格（还原排版） */
function joinSentences(parts: string[]): string {
  let out = '';
  for (const p of parts) {
    if (!out) {
      out = p;
    } else {
      if (/[a-z0-9,.!?]$/i.test(out) && /^[a-z0-9]/i.test(p)) out += ' ';
      out += p;
    }
  }
  return out;
}

/** F1 fix2：短语级去重——无句末标点且含逗号的 tag 串形态句（一期实战形状）按逗号切短语段逐段
 *  覆盖判定：被覆盖短语丢弃，未覆盖短语以 `, ` 重接（保留原文文本，不做词序/大小写改写）；
 *  全部被覆盖 → 返回 null（段不追加）；含句末标点的句子返回原文（句级规则不变，保护散文） */
function dedupTagPhrases(s: string, covered: ReadonlySet<string>): string | null {
  if (/[。！？.!?]/.test(s) || !s.includes(',')) {
    // 句级规则不变：整句覆盖判定（无 ≥2 字符词元的纯标点/单字符句视为被覆盖）
    const toks = tokensOf(s);
    return toks.size > 0 && !tokensCoveredBy(covered, toks) ? s : null;
  }
  const kept = s
    .split(',')
    .map((p) => p.trim())
    .filter((p) => {
      if (!p) return false;
      const toks = tokensOf(p);
      return toks.size > 0 && !tokensCoveredBy(covered, toks);
    });
  return kept.length ? kept.join(', ') : null;
}

/** R7-T2（Round 7 Task 2）：两轮 narrative 短语去重统一封装——第一轮=compile 装配层（audit 前），
 *  第二轮=grounding 替换之后（audit 后）的段级清理。对每段输入文本：按句切分 → dedupTagPhrases
 *  （句级/短语级覆盖判定 + 叙述前缀剥离，散文句保护内置）→ 未覆盖内容 joinSentences 重建；
 *  整段全覆盖 → 该段丢弃。判定逻辑零新增，仅编排复用。 */
function dedupNarrativeSegments(texts: string[], covered: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const text of texts) {
    const kept = splitSentences(text)
      .map((s) => dedupTagPhrases(stripNarrativePrefix(s), covered))
      .filter((s): s is string => s !== null && s.length > 0);
    if (kept.length) out.push(joinSentences(kept));
  }
  return out;
}

/** grounding.py ground 移植：canonical/alias → Citation；fuzzy/miss → match_type 'miss'（原文保留主体在 compile 层） */
export function groundSlotTags(slots: AnimaSlots, search: (tag: string) => CatalogHit[]): Map<string, AnimaCitation> {
  const citations = new Map<string, AnimaCitation>();
  for (const key of SLOT_ORDER) {
    for (const raw of slotOf(slots, key) ?? []) {
      const text = String(raw);
      if (!text.trim()) continue;
      const nkey = normalizeTag(text);
      if (citations.has(nkey)) continue;
      const hits = search(text); // 只取 top hit（compileAnima 缺省 limit 5，F2 候选复用同一 search）
      const top = hits[0];
      if (!top || !top.match_type || !GROUNDED.has(top.match_type)) {
        citations.set(nkey, {
          text,
          record_id: null,
          canonical: null,
          prompt_form: null,
          source: null,
          match_type: 'miss',
        });
        continue;
      }
      citations.set(nkey, {
        text,
        record_id: top.record_id ?? null,
        canonical: top.prompt_form ?? top.raw ?? null,
        prompt_form: top.prompt_form ?? null,
        source: top.record_id ? lookupSource(top.record_id) : null,
        match_type: top.match_type as 'canonical' | 'alias',
      });
    }
  }
  return citations;
}

/** 取 fuzzy 候选（详细 advisory 用）：顶层 fuzzy hits 的 prompt_form（≤3；F3 过滤在 catalog 层已生效） */
export function fuzzyCandidates(tag: string, search: (tag: string) => CatalogHit[]): string[] {
  return search(tag)
    .filter((h) => h.match_type === 'fuzzy')
    .slice(0, 3)
    .map((h) => h.prompt_form ?? h.raw ?? '')
    .filter(Boolean);
}

/** composition.py _build 移植：策略→安全→槽(权重)→narrative→exclusions 组装 */
export function compileAnima(slots: AnimaSlots, opts?: CompileAnimaOptions): CompileAnimaResult {
  const variant = opts?.variant ?? 'base';
  // F2（三期 Task 1）：缺省 limit 1→5 —— groundSlotTags 只取 top hit（语义不变），
  // 同时让 canonical 采纳后处理拿到完整 fuzzy 候选列（≤3）
  // 双入口拆分（spec §3.2）：compile 链路（groundSlotTags/F2/内部 audit 重跑）保持同步
  // exact-only seam——用 searchCatalogSync（永不触发 semantic 层），semantic 命中不参与
  // grounding 与 F2 采纳；异步公共入口 searchCatalog 仅供异步消费方（judge-assembly/工具）。
  const search: (t: string) => CatalogHit[] = opts?.search ?? ((t: string) => searchCatalogSync(t, { limit: 5 }));
  const policy = POLICIES[variant] ?? POLICIES.base;
  const qualityPrefix = slots.qualityPrefix ?? true;
  const citations = groundSlotTags(slots, search);

  const positive: string[] = [];
  const negative: string[] = [];
  let positiveText = '';
  const notes: string[] = [];
  const assumptions: string[] = [];
  const missedKeys = new Set<string>();
  /** G2：段级溯源投影（与 positive/negative push 同序，join 后逐字节等价——由 fidelity golden 把关） */
  const segments: AnimaSegment[] = [];
  const pushSeg = (
    text: string,
    channel: 'positive' | 'negative',
    origin: AnimaSegment['origin'],
    priority: number,
    slot: string | null = null,
    citation: AnimaCitation | null = null,
  ): void => {
    segments.push({ segment_id: `seg${segments.length + 1}`, text, channel, origin, priority, slot, citation });
    if (channel === 'positive') positive.push(text);
    else negative.push(text);
  };

  // 3a: 策略质量词（quality_prefix 门控）
  if (qualityPrefix) {
    for (const t of policy.mandatoryPositive) pushSeg(t, 'positive', 'policy', 100);
    for (const t of policy.mandatoryNegative) pushSeg(t, 'negative', 'policy', 100);
  }
  // 3b: 分级装配（spec §5.3，替换旧「explicit 关断安全种子」）：eff = resolveEffectiveRating(slots)
  // （slots.rating > explicit 布尔 > 全槽关键词扫描 > safe，确定性零 LLM）。
  // 三档种子均注入 positive（safe→safe / sensitive→rating_sensitive / explicit→rating_explicit）；
  // eff!=='safe' 时记 rating_active:<tier> assumption（旧 safety_seed_injected 口径移除）。
  const eff = resolveEffectiveRating(slots);
  for (const t of RATING_SEEDS[eff]) pushSeg(t, 'positive', 'policy', 99);
  if (eff !== 'safe') assumptions.push(`rating_active:${eff}`);
  // 审计 #3（2026-09-12，spec §5.1 L153 原文「rating 与 explicit 同给时 rating 优先 + advisory」）：
  // 兼容映射被覆盖必须可观测——advisory 走 assumptions 面（与 rating_active:* 同通道 push 模式）。
  // 胜出语义零改动：resolveEffectiveRating（safety/rating.ts）本体不动，仅补留痕。
  if (slots.rating !== undefined && slots.explicit === true) assumptions.push('rating_overrides_explicit');
  // policy 分级负向追加（unconditional，不受 qualityPrefix 门控——安全不可关）：
  // sensitive 阻断 explicit 词汇；explicit 阻断未成年硬排除（spec §5.3 策略表）。
  for (const t of RATING_NEGATIVE_ADDITIONS[eff]) pushSeg(t, 'negative', 'policy', 98);
  // 3c: 槽固定 SLOT_ORDER（权重即顺序）——不跨槽去重：忠实复刻上游 composition.py（无去重），
  // 跨槽重复由审计稿 duplicate_segment gate 标记（闭环里模型据 `[duplicate_segment]` 自修正）
  SLOT_ORDER.forEach((slotName, slotIndex) => {
    const tags = slotOf(slots, slotName);
    if (!tags || !tags.length) return;
    const base = 200 + slotIndex * 50;
    tags.forEach((raw, tagIndex) => {
      const tag = String(raw);
      const citation = citations.get(normalizeTag(tag));
      let text: string;
      if (citation && citation.match_type && GROUNDED.has(citation.match_type)) {
        text = citation.prompt_form ?? tag;
      } else {
        text = tag;
        if (citation && citation.match_type === 'miss') {
          const nkey = normalizeTag(tag);
          if (!missedKeys.has(nkey)) {
            missedKeys.add(nkey);
            assumptions.push(`catalog_miss:${tag}`);
          }
        }
      }
      pushSeg(
        text,
        'positive',
        citation && citation.match_type && GROUNDED.has(citation.match_type) ? 'grounded' : 'user-fuzzy',
        base + tagIndex,
        slotName,
        citation ?? null,
      );
    });
  });
  // 3d: narrative 最后。C（Round 8 T2Q）：条件纳入取代 Round8 T1 默认排除——合格的 2-4 句英文
  // NL 场景块是 Anima 官方原生格式（tag+NL 混合方言），应纳入而非一刀切排除。装配前先过确定性
  // NL 质量检查（checkNarrativeQuality）：通过 → 作为 NL 场景块纳入 positive（走既有 F1 第一轮
  // 去重路径）；不通过 → 排除 + advisory `narrative_excluded:<原因>`（sentence_count/cjk/tag_list）。
  // allowNarrative=true 语义升级为「跳过质量检查强制纳入」（出口保留，F1 去重仍生效）。排除发生在
  // 段入列处（pushSeg 之前，非装配后删除）。安全语义独立：isExplicitRequest（3b）始终扫描
  // narrative，排除不影响 explicit 关断判定。
  const narrativeText = slots.narrative?.trim() ?? '';
  if (narrativeText) {
    const reason = opts?.allowNarrative === true ? null : checkNarrativeQuality(narrativeText);
    if (reason === null) {
      // 覆盖集 = narrative 之前已装配的全部 positive 段（policy/安全/槽位）的实词词元并集；
      // 全部被覆盖 → 不追加该 narrative 段（第一轮，与 R7-T2 第二轮共用 dedupNarrativeSegments）
      const covered = new Set<string>();
      for (const seg of positive) for (const t of tokensOf(seg)) covered.add(t);
      const kept = dedupNarrativeSegments([narrativeText], covered);
      if (kept.length) pushSeg(kept[0], 'positive', 'narrative', 2000);
    } else {
      assumptions.push(`narrative_excluded:${reason}`);
    }
  }
  // 3e: exclusions → negative（原样）
  for (const e of slots.exclusions ?? []) pushSeg(String(e), 'negative', 'exclusion', 900);

  // 3f: grounded 引用 notes
  for (const citation of citations.values()) {
    if (citation.match_type && GROUNDED.has(citation.match_type) && citation.record_id) {
      notes.push(`citation:${citation.record_id}:match=${citation.match_type}:canonical=${citation.canonical}`);
    }
  }

  // 派生字符串（与 segments 同源）：等价性证明 = fidelity golden 13 用例逐字节比对
  positiveText = segments
    .filter((s) => s.channel === 'positive')
    .map((s) => s.text)
    .join(', ');
  const negativeText = segments
    .filter((s) => s.channel === 'negative')
    .map((s) => s.text)
    .join(', ');

  // G2 phase_status：policy/composition 恒 PASS；grounding = 存在 record_id citation；
  // inspection = 审计 gates 有 important+（本插件 Severity 联合为 critical|important|minor，
  // 无独立 'conflict' 值）→ ADVISORY。编译/裁剪提示的 tag 预算统一取 ANIMA_TAG_BUDGET；
  // 短 brief 仍可编译，最终数量由 audit 以同一预算常量判定。
  // F2（三期 Task 1）：audit 之后确定性后处理——catalog_miss 的 canonical/alias 候选自动采纳；
  // 替换产生的 gates 以重跑为准（applyCanonicalSubstitutions 内部已重跑 audit），零 LLM。
  // R7-T2：catalogMs 计时窗口扩展到含第二轮 narrative 去重的整个 audit 后处理阶段（纯可观测）
  const tCatalog0 = performance.now();
  const subst = applyCanonicalSubstitutions(positiveText, negativeText, {
    variant,
    slots,
    rating: eff,
    search,
    allowNarrative: opts?.allowNarrative,
    dropUnresolvedMiss: opts?.dropUnresolvedMiss === true,
  });
  if (subst.corrections > 0 || subst.dropped.length > 0) {
    positiveText = subst.positive;
    // segments 投影同步（文本级替换；citation 保持 miss 溯源）
    for (const pair of subst.replacements) {
      const idx = pair.lastIndexOf('→');
      const from = pair.slice(0, idx);
      const to = pair.slice(idx + 1);
      for (const seg of segments) {
        if (seg.channel === 'positive' && seg.text === from) seg.text = to;
      }
      // 被替换片段的 miss assumption 撤除
      const aidx = assumptions.indexOf(`catalog_miss:${from}`);
      if (aidx >= 0) assumptions.splice(aidx, 1);
    }
    // P2'：被丢弃 tag 的段清空 + miss assumption 撤除（概念已由 narrative 承载）
    for (const piece of subst.dropped) {
      for (const seg of segments) {
        if (seg.channel === 'positive' && seg.text === piece) seg.text = '';
      }
      const aidx = assumptions.indexOf(`catalog_miss:${piece}`);
      if (aidx >= 0) assumptions.splice(aidx, 1);
    }
    for (let i = segments.length - 1; i >= 0; i--) {
      if (segments[i].channel === 'positive' && segments[i].text === '') segments.splice(i, 1);
    }
  }
  let gates = subst.gates;
  // R7-T2（Round 7 Task 2，F1 残余）：第二轮 narrative 短语去重——第一轮覆盖判定发生在 grounding
  // 替换（装配期 prompt_form 替换 / F2 audit 后替换）之前，替换改变段面 token 集后短语级残余漏网
  // （三期审计 B1 实证：双 `moon gate`）。覆盖集 = 替换后全部非 narrative positive 段词元并集
  // ∪ 槽位原文 tag 词元——grounding 把槽位文本换成 canonical 形态后，原文侧词元（beside/thin/mist/…）
  // 从段面消失，不补入原文侧则 narrative 中与「替换前原文」相同的短语漏判。全覆盖 → 整段移除，
  // 部分覆盖 → 用保留短语重建段文本；有清理则重跑 audit（gates 以最终重跑为准）。判定复用
  // dedupNarrativeSegments（与第一轮同一封装），幂等：覆盖集不受第二轮清理影响，重跑无变化。
  const narrSegs = segments.filter((s) => s.channel === 'positive' && s.origin === 'narrative');
  if (narrSegs.length) {
    const covered = new Set<string>();
    for (const seg of segments) {
      if (seg.channel !== 'positive' || seg.origin === 'narrative') continue;
      for (const t of tokensOf(seg.text)) covered.add(t);
    }
    for (const key of SLOT_ORDER) {
      // 2026-09-12 P2' 修正：覆盖集用 subst.effectiveSlots（替换/丢弃后视图）——被丢弃 tag 的
      // 词元不得进入覆盖集，否则携带该概念的 narrative 句会被误判「已覆盖」而移除，
      // 导致概念从 tag 列表和 narrative 同时消失
      for (const raw of slotOf(subst.effectiveSlots ?? slots, key) ?? [])
        for (const t of tokensOf(String(raw))) covered.add(t);
    }
    const texts = narrSegs.map((s) => s.text);
    const kept = dedupNarrativeSegments(texts, covered);
    if (kept.length !== texts.length || kept.some((t, i) => t !== texts[i])) {
      // 按序回写：保留段重建文本，整段全覆盖的 narrative 段移除（segment_id 保持派生序，不重编号）
      const removed = new Set(narrSegs.slice(kept.length));
      let k = 0;
      for (const seg of narrSegs) {
        if (removed.has(seg)) continue;
        seg.text = kept[k++];
      }
      for (let i = segments.length - 1; i >= 0; i--) {
        if (removed.has(segments[i])) segments.splice(i, 1);
      }
      positiveText = segments
        .filter((s) => s.channel === 'positive')
        .map((s) => s.text)
        .join(', ');
      // 重跑 audit 用替换后的槽位视图（subst.effectiveSlots），gates 以最终重跑为准；
      // allowNarrative 透传（contentCount 的 narrative 计 1 与装配行为保持一致）；
      // repair r3：透传装配档位 eff——生产丢弃/F2 采纳移除升档词时终检档位不回落（max 与重算取高）
      gates = auditAnima(positiveText, negativeText, {
        variant,
        slots: subst.effectiveSlots,
        rating: eff,
        search,
        allowNarrative: opts?.allowNarrative,
      });
    }
  }
  const catalogMs = performance.now() - tCatalog0;
  const grounding: 'PASS' | 'ADVISORY' = [...citations.values()].some((c) => c.record_id) ? 'PASS' : 'ADVISORY';
  const inspection: 'PASS' | 'ADVISORY' = gates.some(
    (g) => g.severity === 'critical' || (g.severity === 'important' && g.rule !== 'tag_count_out_of_range'),
  )
    ? 'ADVISORY'
    : 'PASS';

  const metadata: CompileAnimaResult['metadata'] = { variant };
  if (slots.subject !== undefined) metadata.subject = slots.subject;

  return {
    positive: positiveText,
    negative: negativeText,
    notes,
    assumptions,
    segments,
    phase_status: { policy: 'PASS', grounding, composition: 'PASS', inspection },
    metadata,
    substitutions: subst.replacements,
    corrections: subst.corrections,
    catalogMs,
  };
}

/* ── inspection.py 移植（audit gates）── */

/** 光效禁词（camera-anima 部署约束：光照渲染由 LoRA/控件承接，prompt 文本出现即触发 LoRA）。
 *  A7（外部基准 2026-09）：导出供 art-direction 卡片一致性测试镜像把关（卡 tag 不得撞本表）。 */
export const LIGHTING_BAN = [
  'sunlight',
  'moonlight',
  'rim light',
  'warm lighting',
  'cool lighting',
  'golden hour glow',
  'soft lighting',
  'backlighting',
  'god rays',
  'light rays',
  'volumetric light',
  'spotlight',
  'candlelight',
  'warm tone',
  'cool tone',
  'sepia',
  'light particles',
  'backlit',
  // 2026-09-12（真实出稿复盘）：moonlit 漏网进 narrative，judge 复审才以 minor 抓到——
  // 补光效派生词（-lit/-lighted 形），与 -light/-lighting 同语义
  'moonlit',
  'sunlit',
  'candlelit',
  'daylight',
  'firelit',
  'moonlit night',
  // 注：去掉了 'neon light'/'streetlights' —— 它们是场景光源对象（霓虹灯/街灯是画面内容），
  // 不是光照渲染 LoRA 触发词；保留的是 true light-effect 词（Anima3 §2 语义）
];

/** 2026-09-15 管线重设计：导出供 compositing 检索包/审计复用（单一事实源，不再复制词表） */
export const MUTUAL_EXCLUSIONS: Array<[string, string]> = [
  ['from front', 'from behind'],
  ['from above', 'from below'],
  ['pov', 'full body'],
  ['looking at viewer', 'facing away'],
  // A4（外部基准 2026-09，对齐 NewBie-LLM-Formatter 冲突清单；substring 语义下逐对核实无脏子串）：
  ['solo', '2girls'],
  ['solo', '2boys'],
  ['solo', '1boy'],
  ['solo', 'multiple girls'],
  ['solo', 'multiple boys'],
  ['open mouth', 'closed mouth'],
  ['spread legs', 'legs together'],
  ['spread fingers', 'clenched hand'],
];

/** A5（外部基准 2026-09）：景别一致性表——framing term → 取景内不可见的内容 tag
 *  （NewBie 规范实证：close-up 时下装/鞋袜/全身 tag 对出图是噪声甚至负向引导）。
 *  close-up|full body 互斥由本表接管（细化到具体内容 tag，文案可执行）；substring 语义
 *  与 MUTUAL_EXCLUSIONS 同款（normalizeText 后 includes）。 */
/** 2026-09-15 管线重设计：导出供 compositing 审计复用（单一事实源） */
export const FRAMING_MISMATCH: Array<[string, string[]]> = [
  ['close-up', ['full body', 'shoes', 'footwear', 'thighhighs', 'pantyhose', 'kneehighs', 'socks']],
  ['upper body', ['full body', 'shoes', 'footwear', 'thighhighs', 'pantyhose', 'kneehighs']],
  ['cowboy shot', ['shoes', 'footwear']],
];

const TAG_COUNT_MIN = ANIMA_TAG_BUDGET.min;
const TAG_COUNT_MAX = ANIMA_TAG_BUDGET.max;

/** F7（Round 8）：tag 软预算阈值——调研档位（DTG/DART 实测：20-40 为推荐档，60+ 为最差档），
 *  段数取推荐档上界 40；字符预算 1200 对应同推荐档 prompt 典型长度上限。常量导出供报告/测试
 *  与后续预算子系统复用，禁止在调用点散落魔法数。 */
export const TAG_BUDGET_MAX_SEGMENTS = ANIMA_TAG_BUDGET.max;
export const TAG_BUDGET_MAX_CHARS = ANIMA_TAG_BUDGET.maxChars;

/** F8（Round 8）：空泛词表——vague_tag minor gate 词源，可扩展。匹配语义：positive 逐逗号分段
 *  后与词表项精确相等（trim + 小写），非子串——atmospheric/beautifully 等词形变化不误报 */
export const VAGUE_TAGS: readonly string[] = [
  'atmosphere',
  'beautiful',
  'stunningly beautiful',
  'amazing',
  'gorgeous',
  'pretty',
  'lovely',
];

function normalizeText(value: string): string {
  return normalizeTag(value);
}

/** inspection.py 逐函数移植：advisories → AuditGate[]（severity 映射：warning/conflict→important，info→minor；非阻断） */
export function inspectAnima(
  positive: string,
  negative: string,
  opts?: { variant?: string; qualityPrefix?: boolean; explicit?: boolean; rating?: Rating; contentCount?: number },
): AuditGate[] {
  const gates: AuditGate[] = [];
  const policy = POLICIES[opts?.variant ?? 'base'] ?? POLICIES.base;
  const qualityPrefix = opts?.qualityPrefix ?? true;

  // duplicate segments（channel 内）
  for (const [channel, text] of [
    ['positive', positive],
    ['negative', negative],
  ] as const) {
    const seen = new Set<string>();
    for (const seg of text.split(', ')) {
      const key = seg.trim().toLowerCase();
      if (key) {
        if (seen.has(key)) {
          gates.push({
            rule: 'duplicate_segment',
            target: 'anima',
            severity: 'important',
            detail: `duplicate segment in ${channel}: ${seg}`,
            source: 'dialect/anima',
          });
        }
        seen.add(key);
      }
    }
  }
  // positive/negative conflict
  const posSet = new Set(
    positive
      .split(', ')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const negSet = new Set(
    negative
      .split(', ')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const overlap = [...posSet].filter((x) => negSet.has(x)).sort();
  if (overlap.length) {
    gates.push({
      rule: 'positive_negative_conflict',
      target: 'anima',
      severity: 'important',
      detail: `same phrase appears in positive and negative: ${overlap[0]}`,
      source: 'dialect/anima',
    });
  }
  // weights
  for (const text of [positive, negative]) {
    if ((text.match(/\(/g) ?? []).length !== (text.match(/\)/g) ?? []).length) {
      gates.push({
        rule: 'unbalanced_parentheses',
        target: 'anima',
        severity: 'important',
        detail: 'weight parentheses are unbalanced',
        source: 'dialect/anima',
      });
    }
    for (const m of text.matchAll(/:\s*([-+]?\d+(?:\.\d+)?)\s*\)?/g)) {
      if (Math.abs(Number(m[1])) > 4) {
        gates.push({
          rule: 'abnormal_weight',
          target: 'anima',
          severity: 'important',
          detail: `weight ${m[1]} is unusually large`,
          source: 'dialect/anima',
        });
      }
    }
  }
  // lighting ban
  const lightText = ' ' + normalizeText(positive) + ' ';
  const found = LIGHTING_BAN.filter((term) => lightText.includes(term)).sort();
  if (found.length) {
    // 2026-09-15（真实会话 gen_1789459886481 实证）：important 永不进修正闭环（闭环只认 critical
    // /judgeFeedback），而本 gate 的唯一修复途径就是修正环（扩写侧重产出）——important 意味着
    // 永久遗留。与 CJK 泄漏守门（下方注释）同理由升格 critical：只有 critical 才能驱动修正环。
    // 源头预防配套：enrichment/engine.ts 已注入 LIGHTING_BAN 部署禁令（扩写侧不再产出禁词）。
    gates.push({
      rule: 'lighting_term_banned',
      target: 'anima',
      severity: 'critical',
      detail: `lora-internal lighting term(s) present: ${found.join(', ')}`,
      source: 'dialect/anima',
    });
  }
  // mutual exclusion
  for (const [first, second] of MUTUAL_EXCLUSIONS) {
    if (lightText.includes(first) && lightText.includes(second)) {
      gates.push({
        rule: 'mutual_exclusion',
        target: 'anima',
        severity: 'important',
        detail: `mutually exclusive tags: ${first} + ${second}`,
        source: 'dialect/anima',
      });
    }
  }
  // A5（外部基准 2026-09）：景别一致性——framing term 与取景外内容 tag 同现 → important
  for (const [framing, mismatches] of FRAMING_MISMATCH) {
    if (!lightText.includes(framing)) continue;
    const hits = mismatches.filter((t) => lightText.includes(t)).sort();
    if (hits.length) {
      gates.push({
        rule: 'framing_tag_mismatch',
        target: 'anima',
        severity: 'important',
        detail: `framing '${framing}' 与取景外内容 tag 同现（画面内不可见，建议删除对应 tag 或改景别）: ${hits.join(', ')}`,
        source: 'dialect/anima',
      });
    }
  }
  // F4（三期 Task 3）：CJK 泄漏守门——anima tag 库无 CJK 条目，中文/假名片段对出图无效（硬伤）。
  // severity = critical：修正闭环只在 critical gate 上触发（important 不进闭环），CJK 必须强制修正。
  // 判定边界与 T2Q narrative NL 检查共用模块级 CJK_RE（语义单源）。
  for (const m of positive.matchAll(CJK_RE)) {
    gates.push({
      rule: 'cjk_in_positive',
      target: 'anima',
      severity: 'critical',
      detail: `cjk fragment in positive (invalid for anima tag library): ${m[0]}`,
      source: 'dialect/anima',
    });
  }
  // tag count（F1：segment 语义——调用方按「槽标签逐项 + narrative 整段计 1」提供 contentCount；
  // 缺省才回退 token 拆分估算，仅脱机近似、不进 golden 路径。T2Q（C）：narrative 计 1 仅在
  // 实际参与装配时成立——allowNarrative=true 强制纳入，或条件纳入下质量检查通过（与 compile 一致））
  const contentCount =
    opts?.contentCount ??
    positive
      .split(', ')
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((t) => !new Set([...(qualityPrefix ? policy.mandatoryPositive : []), 'safe']).has(t)).length;
  if (!(TAG_COUNT_MIN <= contentCount && contentCount <= TAG_COUNT_MAX)) {
    gates.push({
      rule: 'tag_count_out_of_range',
      target: 'anima',
      severity: 'important',
      detail: `${contentCount} content tags (working range ${TAG_COUNT_MIN}-${TAG_COUNT_MAX})`,
      source: 'dialect/anima',
    });
  }
  // F7（Round 8）：tag 软预算闸门——positive 按逗号分段（trim 后非空段）计数，段数超
  // TAG_BUDGET_MAX_SEGMENTS 或字符数超 TAG_BUDGET_MAX_CHARS 任一即报（两者取或，单 gate；
  // 段数优先报告）。质量前缀段（masterpiece 等）计入段数——它们同样占用权重预算（与
  // tag_count 白名单语义相反，系本 gate 有意设计）。severity=important：不翻转 stage.ok
  // （runStage ok 只认 critical）、不单独触发修正闭环，但随 critical/judgeFeedback 进修正
  // feedback 拼接（裁剪指令带给 intent 修正轮，作者环已接线）。
  const budgetSegments = positive
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (budgetSegments.length > TAG_BUDGET_MAX_SEGMENTS || positive.length > TAG_BUDGET_MAX_CHARS) {
    const detail =
      budgetSegments.length > TAG_BUDGET_MAX_SEGMENTS
        ? `当前 ${budgetSegments.length} 段 / 预算 ${TAG_BUDGET_MAX_SEGMENTS}；请按『场景细节>氛围词>次要动作』顺序裁剪，保留主体与核心动作`
        : `当前 ${positive.length} 字符 / 预算 ${TAG_BUDGET_MAX_CHARS}；请按『场景细节>氛围词>次要动作』顺序裁剪，保留主体与核心动作`;
    gates.push({
      rule: 'tag_budget_exceeded',
      target: 'anima',
      severity: 'important',
      detail,
      source: 'dialect/anima',
    });
  }
  // F8（Round 8）：空泛词拦截——positive 逐逗号分段与 VAGUE_TAGS 精确匹配（trim + 小写整段相等）；
  // 质量前缀白名单豁免（masterpiece/best quality/score_x/safe 等，与 tag_count 白名单同源）。
  // severity=minor：advisory 性质不进修正闭环（设计 §F8——空泛词删除属优化非硬伤，避免与预算修正竞争）；
  // 同词重复只报一条（字面重复段由 duplicate_segment 另行负责）。
  const vagueWhitelist = new Set([...(qualityPrefix ? policy.mandatoryPositive : []), 'safe']);
  const seenVague = new Set<string>();
  for (const piece of positive.split(', ')) {
    const p = piece.trim().toLowerCase();
    if (!p || vagueWhitelist.has(p) || seenVague.has(p) || !VAGUE_TAGS.includes(p)) continue;
    seenVague.add(p);
    gates.push({
      rule: 'vague_tag',
      target: 'anima',
      severity: 'minor',
      detail: `建议删除或替换为具象描述: ${p}`,
      source: 'dialect/anima',
    });
  }

  // spec §5.3 终检：硬边界 gate（同形追加，rule = BoundaryViolation.gate；severity=critical 走既有
  // critical 通道，inspection 相应 ADVISORY，不降级为 PASS）。minor 仅非 safe 档触发；nonconsensual/
  // bestiality 全档触发（safety/boundaries.ts 确定性词表，零 LLM）。
  // 语料=positive 单通道：negative 是 block-list 通道（策略负向/exclusions/分级阻断词），计入语料会让
  // explicit 档被自己的阻断词（child/loli/…）永远误触发——计划字面 positive+' '+negative 与
  // RATING_NEGATIVE_ADDITIONS.explicit 自相冲突，取正通道语义（偏差已记任务档案）。
  const effBoundary = resolveEffectiveRating({ rating: opts?.rating, explicit: opts?.explicit });
  for (const v of checkBoundaries(positive, effBoundary)) {
    gates.push({
      rule: v.gate,
      target: 'anima',
      severity: 'critical',
      detail: `hard boundary violation (${v.gate}): matched "${v.matched}" — 需删除或改写`,
      source: 'dialect/anima',
    });
  }

  // spec §6.1 确定性美学 gates（M1 Task 9）：四类锚点缺失 → advisory gate（severity=minor，
  // 不翻转 inspection 的 PASS——派生只认 critical/important）。rule=g.id，detail 携带卡组 id
  // 列表作为修复提示（进【推荐先验】由 LLM 做最终设计决策，spec §6.2 不硬注入）。
  // h3 不接确定性美学 gates（spec §6.1 明示分工：其美学覆盖由评委维度承担）。
  for (const g of detectAestheticGates(positive)) {
    gates.push({
      rule: g.id,
      target: 'anima',
      severity: 'minor',
      detail: `missing ${g.cardField} anchor; 可考虑卡: ${g.cardIds.join(', ')}`,
      source: 'dialect/anima',
    });
  }

  return gates;
}

/** auditAnima：audit gates（含 catalog_miss —— 需要 slots+search 时生成） */
export function auditAnima(
  positive: string,
  negative: string,
  opts?: CompileAnimaOptions & { slots?: AnimaSlots; rating?: Rating },
): AuditGate[] {
  const gates: AuditGate[] = [];
  // 双入口拆分（spec §3.2）：audit 链路保持同步（DialectContract.audit 为同步契约），
  // 缺省 seam 用 searchCatalogSync；注入 seam 返回 semantic 命中时 miss 闸门发
  // semantic_fallback advisory（见下方 catalog_miss 块）。
  const search: (t: string) => CatalogHit[] = opts?.search ?? ((t: string) => searchCatalogSync(t, { limit: 5 }));
  const variant = opts?.variant ?? 'base';
  // catalog_miss（A14：保留原文 + advisory；候选作建议）
  if (opts?.slots) {
    const missed = new Set<string>();
    for (const key of SLOT_ORDER) {
      for (const raw of slotOf(opts.slots, key) ?? []) {
        const text = String(raw);
        const hits = search(text);
        const top = hits[0];
        if (top && top.match_type === 'semantic' && top.prompt_form) {
          // spec §3.2 semantic_fallback（A14 语义延伸）：语义近似命中 → 不发 catalog_miss assumption，
          // 改发 advisory（原文保留不替换——grounding/F2 只认 canonical/alias，semantic 不参与采纳）
          const nkey = normalizeTag(text);
          if (nkey && !missed.has(nkey)) {
            missed.add(nkey);
            gates.push({
              rule: 'semantic_fallback',
              target: 'anima',
              severity: 'minor',
              detail: `semantic_fallback:${text}→${top.prompt_form}（保留原文未替换）`,
              source: 'dialect/anima',
            });
          }
        } else if (!top || !top.match_type || !GROUNDED.has(top.match_type)) {
          const nkey = normalizeTag(text);
          if (nkey && !missed.has(nkey)) {
            missed.add(nkey);
            const candidates = fuzzyCandidates(text, search).join(' / ');
            gates.push({
              rule: 'catalog_miss',
              target: 'anima',
              severity: 'minor',
              detail: candidates
                ? `catalog_miss:${text}（保留原文未替换；catalog 候选可考虑: ${candidates}）`
                : `catalog_miss:${text}（保留原文未替换）`,
              source: 'dialect/anima',
            });
          }
        }
      }
    }
  }
  gates.push(
    ...inspectAnima(positive, negative, {
      variant,
      qualityPrefix: opts?.slots?.qualityPrefix ?? true,
      explicit: opts?.slots?.explicit,
      // repair r3：终检档位 = max(装配档位 opts.rating, effectiveSlots 重算)——装配档位由 compile 透传
      // （3b 已把该档位种子提交进文本），重算视图在生产丢弃/F2 采纳下可能移除升档词，取高堵死回落窗；
      // 无透传（standalone audit）时维持纯重算语义不变。与 3b 复用同一 resolveEffectiveRating。
      rating: maxTier(opts?.rating, opts?.slots ? resolveEffectiveRating(opts.slots) : undefined),
      // T2Q（C）：narrative 计 1 与 compile 装配一致——强制纳入（allowNarrative=true）或条件纳入
      // （质量检查通过）才计 1；被排除的 narrative 不计
      contentCount: opts?.slots
        ? SLOT_ORDER.reduce((sum, key) => sum + (slotOf(opts.slots!, key)?.length ?? 0), 0) +
          (narrativeIncluded(opts.slots, opts.allowNarrative) ? 1 : 0)
        : undefined,
    }),
  );
  return gates;
}

/* ── F2（三期 Task 1）：catalog_miss 的 canonical/alias 候选确定性自动采纳（零 LLM）── */

export interface CanonicalSubstitutionResult {
  /** 替换后的 positive（无替换时与入参逐字节相同） */
  positive: string;
  /** 替换计数（observability.corrections 来源） */
  corrections: number;
  /** 替换对（`原片段→新tag`） */
  replacements: string[];
  /** P2'：被丢弃的 miss 槽位 tag（内容槽落不到 exact 形式 → 移除，概念由 narrative 承载） */
  dropped: string[];
  /** advisory（`canonical_substitution:原片段→新tag`；含 `catalog_miss_dropped:片段`） */
  advisories: string[];
  /** 替换后重跑的 audit gates（无替换时为当次 audit gates） */
  gates: AuditGate[];
  /** R7-T2：替换生效后的槽位视图（原文片段已换 canonical tag；无 slots 时 undefined）——
   *  供 compile 层在后续段级清理后以同一视图重跑 audit，避免重复推导 */
  effectiveSlots?: AnimaSlots;
}

/**
 * audit 之后的确定性后处理：对 positive 中每个 catalog_miss 片段（top hit 非 canonical/alias），
 * 取 F3 过滤后的 fuzzy 候选逐个 searchCatalog 验证，第一个 canonical/alias 命中者替换该片段；
 * 有替换则重跑 audit（gates 以重跑为准）。无命中 → 保留原文（现行为）。幂等：替换结果本身
 * 是 canonical/alias，重跑不再产生新替换。采纳范围：slots 在场时限槽位原文 tag（narrative 散文句
 * 不动）；无 slots 直调时限非句型片段。候选还须是 miss 片段的词级子集（防同前缀噪声误采纳）。
 */
export function applyCanonicalSubstitutions(
  positive: string,
  negative: string,
  opts?: CompileAnimaOptions & { slots?: AnimaSlots; rating?: Rating },
): CanonicalSubstitutionResult {
  const search: (t: string) => CatalogHit[] = opts?.search ?? ((t: string) => searchCatalogSync(t, { limit: 5 }));
  const variant = opts?.variant ?? 'base';
  const replacements: string[] = [];
  const dropped: string[] = [];
  const advisories: string[] = [];
  // slots 在场时只采纳「槽位原文 tag」片段 —— narrative 散文句/派生片段不做标签替换（防止 prose 变异）
  const slotTags = new Map<string, string>(); // tag → 槽位名
  if (opts?.slots) {
    for (const key of SLOT_ORDER) {
      for (const raw of slotOf(opts.slots, key) ?? []) slotTags.set(String(raw), key);
    }
  }
  // P2'（DanbooruSearch 式证据流）：可丢弃槽位——内容型槽的 miss 片段落不到 exact 形式 →
  // 从 tag 列表删除（概念由 narrative 承载，tag 列表只留已验证形式）。身份/结构槽永不丢。
  const DROPPABLE_SLOTS = new Set(['appearance', 'clothing', 'pose_action', 'scene', 'detail_mood']);
  const pieces = positive
    .split(', ')
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out = pieces.map((piece) => {
    const key = normalizeTag(piece);
    if (!key || seen.has(key)) return piece;
    seen.add(key);
    // 句型保护（无 slots 直调时）：narrative 散文句（含句末标点）不参与标签替换
    if (/[.。!！?？]/.test(piece)) return piece;
    if (slotTags.size && !slotTags.has(piece)) return piece;
    const top = search(piece)[0];
    if (top && top.match_type && GROUNDED.has(top.match_type)) return piece;
    for (const cand of fuzzyCandidates(piece, search)) {
      // 采纳守卫（比建议层更严）：候选必须是 miss 片段的词级子集（如 'moon gate' ⊆ 'beside a moon gate'）。
      // 字符重合率挡不住 `rim light→rimuriel` 这类同前缀噪声，词级子集才保证替换语义不漂移。
      const pieceTokens = new Set(normalizeTag(piece).split(' ').filter(Boolean));
      const candTokens = normalizeTag(cand).split(' ').filter(Boolean);
      if (!candTokens.length || !candTokens.every((t) => pieceTokens.has(t))) continue;
      // 2026-09-12 P1（真实出稿两轮 judge blocker 的机械根源）：归化禁丢中心名词、禁词序重排——
      // 「flowing sleeves→flowing」（丢中心名词 sleeves，剩孤立修饰词）与「flowing hair→hair flowing」
      // （重排后 miss）都是替换本身制造了新的无证据 tag。规则：①候选末词必须保留片段末词
      // （中心名词，如 beside a moon gate→moon gate ✓、flowing sleeves→flowing ✗）；
      // ②多词候选必须保持片段词序（子序列匹配，如 flowing hair→hair flowing ✗）。
      // 落不到 → 保留原文（交由 judge findings / 修复轮处理）。
      const pieceSeq = normalizeTag(piece).split(' ').filter(Boolean);
      if (candTokens.length > 1) {
        let idx = 0;
        let inOrder = true;
        for (const t of candTokens) {
          const found = pieceSeq.indexOf(t, idx);
          if (found < 0) {
            inOrder = false;
            break;
          }
          idx = found + 1;
        }
        if (!inOrder) continue;
      }
      if (pieceSeq.length > 0 && candTokens[candTokens.length - 1] !== pieceSeq[pieceSeq.length - 1]) continue;
      const verified = search(cand)[0];
      if (verified && verified.match_type && GROUNDED.has(verified.match_type)) {
        const to = verified.prompt_form ?? cand;
        replacements.push(`${piece}→${to}`);
        advisories.push(`canonical_substitution:${piece}→${to}`);
        return to;
      }
    }
    // P2'：可丢弃内容槽 miss 且无 exact 落点 → 删除该 tag（advisory 可观测）。
    // 仅当 dropUnresolvedMiss 开启（生产管线）。
    // 例外①：lighting_term_banned 词（rim light 等）不 drop——该 gate 驱动修复闭环，先删后审会绕过它；
    // 例外②：CJK 片段——cjk_in_positive 是 critical gate，靠它触发修复轮回炉（LLM 重写语言）。
    const slotKey = opts?.slots ? slotTags.get(piece) : undefined;
    const bannedLight = LIGHTING_BAN.some((b) => piece.toLowerCase().includes(b));
    if (
      opts?.dropUnresolvedMiss === true &&
      slotKey &&
      DROPPABLE_SLOTS.has(slotKey) &&
      !bannedLight &&
      !/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(piece)
    ) {
      dropped.push(piece);
      advisories.push(`catalog_miss_dropped:${piece}`);
      return '';
    }
    return piece;
  });
  if (!replacements.length && !dropped.length) {
    return {
      positive,
      corrections: 0,
      replacements,
      dropped,
      advisories,
      gates: auditAnima(positive, negative, {
        variant,
        slots: opts?.slots,
        rating: opts?.rating,
        search,
        allowNarrative: opts?.allowNarrative,
      }),
      effectiveSlots: opts?.slots,
    };
  }
  const newPositive = out.filter((s) => s !== '').join(', ');
  // 重跑 audit 用替换/丢弃后的槽位视图（原文片段已换 canonical 或移除 → 对应 miss gate 消失）
  let effectiveSlots = opts?.slots;
  if (opts?.slots) {
    const toMap = new Map(
      replacements.map((p) => [p.slice(0, p.lastIndexOf('→')), p.slice(p.lastIndexOf('→') + 1)] as const),
    );
    const droppedSet = new Set(dropped);
    effectiveSlots = { ...opts.slots };
    for (const key of SLOT_ORDER) {
      const tags = slotOf(opts.slots, key);
      if (!tags) continue;
      let mapped = tags.map((t) => toMap.get(String(t)) ?? String(t));
      if (droppedSet.size) mapped = mapped.filter((t) => !droppedSet.has(t));
      (effectiveSlots as Record<string, unknown>)[key] = mapped;
    }
  }
  return {
    positive: newPositive,
    corrections: replacements.length,
    replacements,
    dropped,
    advisories,
    gates: auditAnima(newPositive, negative, {
      variant,
      slots: effectiveSlots,
      rating: opts?.rating,
      search,
      allowNarrative: opts?.allowNarrative,
    }),
    effectiveSlots,
  };
}

/** relation_overlay 降级挂载（先查 overlayStatus，缺失 → advisory；void 契约） */
let _overlayAdvisories: string[] = [];
export function overlayAdvisory(): string[] {
  return [..._overlayAdvisories];
}

export function applyRelationOverlay(catalog: { overlayStatus(): string }): void {
  if (catalog.overlayStatus() !== 'available') {
    _overlayAdvisories = ['overlay_unavailable'];
  }
}

/** 便捷导出：variant 策略表供报告/测试 */
export function variantPolicy(variant: string): Policy {
  return POLICIES[variant] ?? POLICIES.base;
}

/* ── Task 5：方言注册（validateAnimaSlots 收敛 _coerce_brief 校验）── */

const ANIMA_SLOT_KEYS = new Set([
  'count_gender',
  'character',
  'artist',
  'appearance',
  'clothing',
  'pose_action',
  'expression',
  'camera',
  'scene',
  'detail_mood',
]);
/** brief 扩展字段（composition.py _coerce_brief 契约）：exclusions string[]；qualityPrefix/explicit boolean */
const ANIMA_BOOL_KEYS = new Set(['qualityPrefix', 'explicit']);

/** composition.py _coerce_brief 移植：槽位键白名单 + 类型校验（narrative string、exclusions string[]、qualityPrefix/explicit boolean、rating 三档枚举、其余槽 string[]） */
export function validateAnimaSlots(slots: unknown): string | undefined {
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return 'anima 需要 slots 对象';
  const s = slots as Record<string, unknown>;
  for (const k of Object.keys(s)) {
    if (k === 'narrative') {
      if (typeof s[k] !== 'string') return 'narrative 需为 string';
      continue;
    }
    if (k === 'exclusions') {
      if (!Array.isArray(s[k]) || (s[k] as unknown[]).some((x) => typeof x !== 'string'))
        return 'exclusions 需为 string[]';
      continue;
    }
    if (k === 'subject') {
      if (typeof s[k] !== 'string') return 'subject 需为 string';
      continue;
    }
    if (ANIMA_BOOL_KEYS.has(k)) {
      if (typeof s[k] !== 'boolean') return `${k} 需为 boolean`;
      continue;
    }
    // P0 修复（t1，spec §5.1 链路完整性）：rating 是 AnimaSlots 正式安全槽（接口 Task 8 已含），
    // 白名单此前缺失 → 编排层确定性写入 slots.rating 后在 normalize 即被拒（未知槽位: rating），
    // 声明档位无法直达组装层。类型 = Rating 三档枚举（安全数据只接受合法档位字面量）。
    if (k === 'rating') {
      if (s[k] !== 'safe' && s[k] !== 'sensitive' && s[k] !== 'explicit') return 'rating 需为 safe|sensitive|explicit';
      continue;
    }
    if (!ANIMA_SLOT_KEYS.has(k)) return `未知槽位: ${k}`;
    if (!Array.isArray(s[k]) || (s[k] as unknown[]).some((x) => typeof x !== 'string'))
      return `槽位 ${k} 需为 string[]`;
  }
  return undefined;
}

export function registerAnimaDialect(): void {
  const contract: DialectContract<Record<string, unknown>, CompileAnimaResult> = {
    id: 'anima',
    label: 'Anima',
    auditOnlyOk: true,
    normalize: (input) => {
      const record = input as unknown as Record<string, unknown> | undefined;
      const formFields = record?.formFields && typeof record.formFields === 'object' && !Array.isArray(record.formFields)
        ? record.formFields as Record<string, unknown>
        : {};
      const hasH3FormFields = ['subject', 'scene', 'references', 'videos', 'audios', 'duration_seconds', 'ambient', 'music', 'output_mode'].some((key) => key in formFields);
      if (record?.scenarioId !== undefined || record?.shots !== undefined || hasH3FormFields) {
        return { error: 'scenario_id/form_fields/shots 仅适用于 H3；请检查输入的目标方言' };
      }
      const variant = record?.variant;
      if (variant !== undefined && variant !== 'base' && variant !== 'aesthetic' && variant !== 'turbo') {
        return { error: `未知 variant: ${String(variant)}` };
      }
      const slots = record?.slots as Record<string, unknown> | undefined;
      const err = validateAnimaSlots(slots);
      if (err) return { error: err };
      return { value: slots as Record<string, unknown> };
    },
    projectEnvelope: (compiled) => compiled.phase_status ? { phase_status: compiled.phase_status } : {},
    compile: (slots, opts) => {
      const variant = (opts.variant as 'base' | 'aesthetic' | 'turbo') ?? 'base';
      // 2026-09-12 P2'：生产管线开启证据流丢弃（内容槽 miss 落不到 exact → 删除）；
      // 单测/直调缺省关闭（保持历史「原文保留」语义，见 anima-f1-dedup 等 nullSearch 约定）
      return compileAnima(slots as AnimaSlots, { variant, dropUnresolvedMiss: true });
    },
    audit: (compiled, ctx) => {
      const variant = (ctx.variant as 'base' | 'aesthetic' | 'turbo') ?? 'base';
      const slots = ctx.shots as unknown as AnimaSlots; // runStage audit ctx.shots = 归一化 value（slots）
      return { gates: auditAnima(compiled.positive, compiled.negative, { variant, slots }) };
    },
    targetSlotHint: 't2i.prompt',
    rubric: ANIMA_RUBRIC,
    // M5-T2（D1，design §2.1）：意图形态 = 蓝图（默认路径蓝图形态迁移）。
    // 回滚面：本行 form 改 'slots'（revert 单行）。运行时 env 开关已随 D8 作废删除
    // （design 2026-09-15-prompt-pipeline-redesign §D8），src 中不存在 PM_AUTHOR_INTENT_FORM 读取点。
    // persona/schema 保留（rollback 时 slots 直译原样可用）。
    intent: {
      persona: ANIMA_PERSONA,
      schema: ANIMA_SCHEMA,
      form: 'blueprint',
      blueprintPersona: ANIMA_BLUEPRINT_PERSONA,
      blueprintSchema: ANIMA_BLUEPRINT_SCHEMA,
      blueprintExpectedMedia: 'image',
    },
    // 方言包声明（spec §9，Task 4）：能力/约束/审美（license 无官方资产声明）
    capabilities: {
      native_negative: true, // anima 有独立 negative 通道
      supports_audio: false, // anima 无音频语法
      supports_dialogue: false, // anima 无对白语法
      camera_axes: 0, // anima camera 为离散角度标签（camera[] 槽），非轴运镜
      media_targets: ['image'],
      aspect_ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'], // 与现有 ASPECT_COMMON 一致
      duration_range: [0, 0], // image 方言无时长约束（0 = 不适用）
      max_prompt_chars: 0, // 无官方字符上限（0 = 不适用）
      budget_quality_cap: 0, // 无 budget 子系统（0 = 不适用）
    },
    constraints: {
      // anima 输入校验走 validateAnimaSlots（返回 error 字符串，非 AuditGate[]）；无契约闸门表 → 空
      validate: () => [],
    },
    aesthetics: {
      forbidden_words: [], // Phase 2 内容化治理（现有 LIGHTING_BAN 为审计内部私有列表）
      few_shot_examples: [],
      style_hints: [], // 风格库 Phase 2
    },
  };
  registerDialect(contract);
}

// 模块级副作用注册：plugin/index.ts import 本模块即完成装配
registerAnimaDialect();
