/**
 * S4 确定性审计（spec 2026-09-17 agentic-pipeline-redesign §6）：成文产物的机器契约谓词集。
 * 任一 critical → 进修复轮（同时审计 LLM 每轮必跑，A3——本门不再承担全部审核职责）。
 * 词表复用 dialect/anima.ts 单一事实源（LIGHTING_BAN / FRAMING_MISMATCH / MUTUAL_EXCLUSIONS）。
 * fabricated_tag（A5）：tag 合法性经注入 verifyTag 直查 catalog（canonical/alias/artist），不再依赖检索包。
 * 检索包依赖已随 S2.5 层废除（A1）：unresolved_dropped 门删除。
 */
import type { WriterOutput } from '../agents/writer/index.js';
import { assemblePositive } from '../pipeline/fallback.js';
import type { SemanticBlueprint } from '../../../kernel/store/blueprint-semantic-schema.js';
import { detectTagForm, isEnumLeafPath } from '../../../kernel/store/blueprint-semantic-schema.js';
import { LIGHTING_BAN, FRAMING_MISMATCH, MUTUAL_EXCLUSIONS } from '../dialect/index.js';

export type Rating = 'safe' | 'sensitive' | 'explicit';
export type GateSeverity = 'minor' | 'important' | 'critical';

export interface CompositingGate {
  rule: string;
  severity: GateSeverity;
  detail: string;
  source: 'compositing/audit';
}

export interface AuditOptions {
  /** A5：tag 合法性直查（canonical/alias/artist 命中 = true）；缺省 → fabricated_tag 门跳过 */
  verifyTag?: (tag: string) => boolean;
  rating: Rating;
  minTags?: number;
  maxTags?: number;
  maxChars?: number;
  overlapThreshold?: number;
  /** bge-base-en-v1.5 相似度注入点（nl 句 × tag）；不可用时传 undefined → 仅词面 + advisory */
  vectorSim?: (nlSentence: string, tag: string) => number | undefined;
}

import { ANIMA_TAG_BUDGET, RATING_SEEDS } from './policy.js';
const MIN_TAGS = ANIMA_TAG_BUDGET.min;
const MAX_TAGS = ANIMA_TAG_BUDGET.max;
const MAX_CHARS = ANIMA_TAG_BUDGET.maxChars;
/** WRITER_RULES N3 的机器镜像：NL 尾句数上限（2-4 句，取上界）。 */
export const NL_MAX_SENTENCES = 4;
const OVERLAP_THRESHOLD = 0.85;

const norm = (s: string): string => s.trim().toLowerCase();

/** NL 分句（nl_tag_overlap 与 vector-sim prewarm 共用单一事实源，防切分漂移；audit P1） */
export function splitNlSentences(nl: string): string[] {
  return nl.split(/(?<=\.)\s+/).filter((s) => s.trim() !== '');
}

export function auditCompositing(out: WriterOutput, bp: SemanticBlueprint, opts: AuditOptions): CompositingGate[] {
  const gates: CompositingGate[] = [];
  const push = (rule: string, severity: GateSeverity, detail: string): void => {
    gates.push({ rule, severity, detail, source: 'compositing/audit' });
  };

  // fabricated_tag（A5）：tag.text 必须经 verifyTag 直查 catalog 命中（canonical/alias/artist）；
  // verbatim 约束 tag（source_concept='verbatim'）豁免——用户原文优先于词表（2026-11-24 根因③）
  const verbatimSet = new Set((bp.verbatim_constraints ?? []).map((c) => norm(c)));
  const isVerbatim = (text: string): boolean => verbatimSet.has(norm(text));
  if (opts.verifyTag) {
    for (const t of out.tags) {
      if (isVerbatim(t.text)) continue;
      if (!opts.verifyTag(t.text)) {
        push(
          'fabricated_tag',
          'critical',
          `tag '${t.text}' not verified in catalog; required_fix: query catalog for the real prompt_form or move the concept to NL`,
        );
      }
    }
  }

  // duplicate_tag（2026-09-16 用户裁决：审核层四查之一——重复 tag 可机检）：规范化后精确重复
  const seenTexts = new Set<string>();
  for (const t of out.tags) {
    if (seenTexts.has(norm(t.text))) {
      push(
        'duplicate_tag',
        'critical',
        `duplicate tag '${t.text}' (source_concept ${t.source_concept}); required_fix: keep one, merge the other into NL if it adds relation/exposure info`,
      );
    }
    seenTexts.add(norm(t.text));
  }

  // tag_order（T3 权重序的可机检投影）：已知 rank 的 tag 序列必须非降——违反 = important
  // （搭车反馈；顺序"通顺"的语义级判断归审计 LLM 维度 E）
  const ORDER_RANK: Array<[RegExp, number]> = [
    [/^S\d+\.identity$/, 1],
    [/^core\.style_hints/, 2], // artist 槽
    [/^S\d+\.appearance$/, 3],
    [/^S\d+\.pose$/, 4],
    [/^S\d+\.expression$/, 5],
    [/^composition\.(framing|camera_angle)$/, 6],
    [/^core\.scene\./, 7],
    [/^mood$/, 8],
  ];
  const rankOf = (sourceConcept: string): number | undefined => {
    for (const [re, r] of ORDER_RANK) if (re.test(sourceConcept)) return r;
    return undefined;
  };
  let lastRank = -1;
  let orderViolations = 0;
  for (const t of out.tags) {
    const r = rankOf(t.source_concept);
    if (r === undefined) continue;
    if (r < lastRank) {
      push(
        'tag_order',
        'important',
        `tag '${t.text}' (${t.source_concept}, rank ${r}) breaks T3 weight order after rank ${lastRank}`,
      );
      orderViolations++;
      if (orderViolations >= 5) break;
    } else {
      lastRank = r;
    }
  }

  // nl_sentence_budget：NL 尾句数上限（缺陷 A/B #47，2026-11-26）。
  // 背景：WRITER_RULES N4 硬性要求「NL 长度 2-4 句英文」，但旧 audit 只校验字符预算
  // （positive ≤ 1200 / NL_CHAR_BUDGET 600），不校验句数——实测 writer 可交出 5-6 段长散文
  // 仍全绿通过。Civitai 高赞基准（docs/research/2026-11-25-civitai-quality-benchmark.md
  // §2.1 R6/R5）显示成品 prompt 以 tag 串为主体、NL 只作短尾段收束；长散文会稀释 tag 权重。
  // 判据取 persona 原文上限（4 句），超出即 critical——这是契约违反，不是风格偏好。
  const sentences = splitNlSentences(out.nl);
  if (sentences.length > NL_MAX_SENTENCES) {
    push(
      'nl_sentence_budget',
      'critical',
      `NL tail has ${sentences.length} sentences > ${NL_MAX_SENTENCES} (N3: 2-4 English sentences); required_fix: compress to the four permitted info classes (composition ratio / light source + exposure / unverifiable concepts / color hierarchy)`,
    );
  }

  // nl_tag_overlap：词面包含 或 bge-base-en-v1.5 余弦 ≥ 阈值（spec §7 D6）
  let vectorUnavailable = false;
  let vectorChecked = false;
  for (const s of sentences) {
    for (const t of out.tags) {
      if (norm(s).includes(norm(t.text))) {
        push('nl_tag_overlap', 'critical', `NL sentence restates tag '${t.text}': "${s.slice(0, 120)}"`);
        continue;
      }
      if (opts.vectorSim) {
        const sim = opts.vectorSim(s, t.text);
        vectorChecked = true;
        if (sim !== undefined && sim >= (opts.overlapThreshold ?? OVERLAP_THRESHOLD)) {
          push(
            'nl_tag_overlap',
            'critical',
            `NL sentence semantically overlaps tag '${t.text}' (sim=${sim.toFixed(2)}): "${s.slice(0, 120)}"`,
          );
        }
      } else {
        vectorUnavailable = true;
      }
    }
  }
  if (vectorUnavailable && !vectorChecked) {
    push('overlap_vector_unavailable', 'minor', 'vectorSim not provided; nl_tag_overlap checked lexically only');
  }

  // tag_in_blueprint：V1 蓝图文本字段零 tag 形态（D3；S1 解析层同款谓词）。
  // verbatim_constraints 不参与扫描——用户原文（如 ChenXin-01）合法含连字标识（2026-11-24）。
  // 2026-12-01 I2 类型分派：枚举叶子（grading_look/direction/dof/rule…）由枚举表保证合法，
  // 扫描跳过——修「teal_orange / three_quarter 等合法 snake_case 枚举被误判 tag 形态」。
  const bpPaths: string[] = [];
  const scan = (node: unknown, path: string): void => {
    if (path === 'verbatim_constraints') return;
    if (typeof node === 'string') {
      if (!isEnumLeafPath(path) && detectTagForm(node)) bpPaths.push(path || '(root)');
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((x, i) => scan(x, `${path}[${i}]`));
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) scan(v, path ? `${path}.${k}` : k);
    }
  };
  scan(bp, '');
  if (bpPaths.length > 0)
    push('tag_in_blueprint', 'critical', `blueprint fields contain tag-form words: ${bpPaths.join(',')}`);

  // tag_budget：数量 + 字符（spec §6 T7）。writer 可自由查字典，20 下限恢复硬门。
  const min = opts.minTags ?? MIN_TAGS;
  const max = opts.maxTags ?? MAX_TAGS;
  const maxChars = opts.maxChars ?? MAX_CHARS;
  if (out.tags.length < min || out.tags.length > max) {
    push('tag_budget', 'critical', `tag count ${out.tags.length} outside [${min},${max}]`);
  }
  const positive = assemblePositive(out, opts.rating);
  if (positive.length > maxChars) {
    push('tag_budget', 'critical', `positive ${positive.length} chars > ${maxChars}`);
  }

  // mutual_exclusion：tag 对（沿 anima 词表，severity=important 沿现行语义）
  const tagNorms = out.tags.map((t) => norm(t.text));
  for (const [first, second] of MUTUAL_EXCLUSIONS) {
    if (tagNorms.some((t) => t.includes(norm(first))) && tagNorms.some((t) => t.includes(norm(second)))) {
      push('mutual_exclusion', 'important', `mutually exclusive tags: ${first} + ${second}`);
    }
  }

  // framing_consistency：framing term → 取景外内容 tag（沿 anima FRAMING_MISMATCH 表）
  const framingText = norm(`${bp.composition.framing} ${out.tags.map((t) => t.text).join(' ')}`);
  for (const [framing, mismatches] of FRAMING_MISMATCH) {
    if (framingText.includes(framing)) {
      for (const m of mismatches) {
        if (tagNorms.some((t) => t.includes(norm(m)))) {
          push('framing_consistency', 'important', `framing '${framing}' excludes '${m}' (out of frame)`);
        }
      }
    }
  }

  // lighting_term_banned：positive 命中 LIGHTING_BAN 词表（沿 anima 部署禁令）
  const bannedLight = LIGHTING_BAN.filter((term) => positive.toLowerCase().includes(term)).sort();
  if (bannedLight.length > 0) {
    push(
      'lighting_term_banned',
      'critical',
      `banned lighting terms in positive: ${bannedLight.join(', ')}; light must be written as scene objects`,
    );
  }

  // cjk_in_positive
  if (/[\u4e00-\u9fff]/.test(positive)) {
    push('cjk_in_positive', 'critical', 'CJK characters in positive; writer output must be English');
  }

  // rating_seed：positive 缺档位种子词（确定性注入缺失即违规）
  const positiveSegments = new Set(positive.split(',').map(norm));
  for (const seed of RATING_SEEDS[opts.rating]) {
    if (!positiveSegments.has(seed)) {
      push('rating_seed', 'critical', `positive missing rating seed '${seed}'`);
    }
  }

  // artist_whitelist：@tag 必须经 verifyTag 命中（artist registry）；verbatim 豁免同上
  if (opts.verifyTag) {
    for (const t of out.tags) {
      if (t.text.startsWith('@') && !isVerbatim(t.text) && !opts.verifyTag(t.text)) {
        push('artist_whitelist', 'critical', `artist tag '${t.text}' not verified in catalog artist registry`);
      }
    }
  }

  // verbatim_constraint_missing（2026-11-24 根因③闭环）：用户点名原文必须逐字在场
  for (const c of bp.verbatim_constraints ?? []) {
    const cs = c.trim();
    if (cs === '') continue;
    if (!positive.toLowerCase().includes(cs.toLowerCase())) {
      push(
        'verbatim_constraint_missing',
        'important',
        `user verbatim constraint '${cs}' missing from positive; required_fix: include it verbatim in tags or NL`,
      );
    }
  }

  return gates;
}
