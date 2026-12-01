/**
 * compositing 编排器（spec 2026-09-17 agentic-pipeline-redesign，第三版管线）：
 * S2 扩写 → S3 成文（pm-writer，工具查字典）→ S4 双轨审核（机器门 ∥ pm-auditor 每轮必跑，A3）
 * → S5 修复（独立 pm-repairer，A4；≤2 轮，每轮修复后重跑 S4）。
 * A1：检索层（S2.5 检索包）已废除——writer 不再吃 evidence pack，tag 合法性由
 * writer 工具自证 + 机审 verifyTag 直查（A5）双保险。
 * 依赖全部注入（enrich/writer/auditor/repair runner、verifyTag、search、vectorSim）——
 * 本模块零 host 依赖、可全 mock 测试。
 * 失败语义：writer/repair 失败/耗尽 → deterministicCompose 回退（D7 fail-open，永不空手出稿）；
 * auditor 故障 → advisory 降级（机器门独立成立）。
 */
import { runSemanticEnrich } from '../agents/enrich/index.js';
import { buildWriterPrompt, parseWriterOutput, type WriterOutput } from '../agents/writer/index.js';
import { auditCompositing, type CompositingGate } from '../audit/rules.js';
import { assemblePositive, assembleNegative, deterministicCompose, type FallbackSearch } from './fallback.js';
import { buildAuditorPrompt, parseAuditorVerdict, type AuditorVerdict } from '../agents/auditor/index.js';
import { buildRepairPrompt, parseRepairOutput } from '../agents/repairer/index.js';
import type { SemanticBlueprint } from '../../../kernel/store/blueprint-semantic-schema.js';
import { renderDepth, type DepthRender } from '../../../kernel/store/blueprint-depth.js';
import type { StylePresetV2 } from '../../../kernel/styles/schema.js';
import type { Rating } from '../../../kernel/types.js';
import type { CaptainPlanV1 } from '../../../kernel/captain/plan.js';
import type { ArtDirectionRecommendation } from '../../../kernel/enrichment/art-direction-apply.js';
import { CallerCancelledError } from '../../../kernel/llm/cancel.js';

function rethrowIfCancelled(error: unknown): void {
  if (error instanceof CallerCancelledError || (error instanceof Error && error.name === 'CallerCancelledError')) throw error;
}

export interface CompositingDeps {
  /** S2 扩写 runner（pm-enrich 子代理）；缺省 → enrich_skipped 降级 */
  enrichRunner?: (taskText: string) => Promise<string>;
  /** S3 成文 runner（pm-writer 子代理，工具开放 catalog_search）；缺省 → 立即回退 deterministicCompose */
  writerRunner?: (taskText: string) => Promise<string>;
  /** S4 审计 runner（pm-auditor 子代理，工具开放 catalog_search）；缺省 → 仅机器门（judge_mode=off 语义） */
  auditorRunner?: (taskText: string) => Promise<string>;
  /** S5 修复 runner（pm-repairer 子代理，工具开放 catalog_search）；缺省 → 记为 repair_unavailable:no_runner 并结束修复循环 */
  repairRunner?: (taskText: string) => Promise<string>;
  /** A5：tag 合法性直查（canonical/alias/artist 命中 = true）；缺省 → fabricated_tag 门跳过 */
  verifyTag?: (tag: string) => boolean;
  /** 回退直查缝（A6）：deterministicCompose 的 catalog 同步查询 */
  search: FallbackSearch;
  /** bge-base-en-v1.5 相似度注入点（NL 句 × tag）；缺省 → 审计仅词面 + overlap_vector_unavailable */
  vectorSim?: (a: string, b: string) => number | undefined;
  /** 审计前预热向量缓存（嵌入异步而审计同步，故拆两半）；缺省 → sim 对未缓存对 undefined */
  vectorPrewarm?: (nl: string, tags: string[]) => Promise<void>;
  /**
   * 风格预设目录（blueprint-depth-v2 §2.3）：`core.style.preset_id` 的解析源。
   * 缺省 → 预设解析恒 advisory `style_preset_unknown`，freeform 仍生效（fail-soft）。
   */
  stylePresets?: readonly StylePresetV2[];
}

export interface CompositingOutcome {
  ok: boolean;
  /** audit P3：质量三态——调用方读此一键即知产品质量带，无需解析 advisories。ok 语义不变（D7） */
  quality: 'passed' | 'degraded' | 'fallback';
  positive: string;
  negative: string;
  gates: CompositingGate[];
  advisories: string[];
  corrections: number;
  fallbackUsed: boolean;
  v1: SemanticBlueprint;
  auditor?: AuditorVerdict;
  /** 审计 findings 投影（[severity] requiredFix）——修复轮输入之一 */
  auditorFeedback: string[];
  trace: Array<{ name: 'semantic_enrich' | 'writer_loop'; ms: number }>;
}

export interface CompositingOpts {
  maxCorrections?: number;
  /** 透传 auditCompositing（测试 fixture tag 数常小于预算下限；生产缺省 20） */
  minTags?: number;
  /**
   * 2026-11-24 captain M1（spec docs/specs/2026-11-24-captain-orchestration-design.md）：
   * 船长计划（白名单旋钮）。M1 消费面：enrich.depth='lean' → 跳过 S2；
   * repair.maxRounds / auditor.mode 由调用方换算（maxCorrections / auditorRunner 装配）。
   * null/缺省 = 现状行为（D7/机器门/A4 不受计划影响）。
   */
  plan?: CaptainPlanV1 | null;
  /** Explicit art-direction color priors are advisory and pass through only the existing S2 prompt. */
  recommendations?: readonly ArtDirectionRecommendation[];
}

export async function orchestrateCompositing(
  v0: SemanticBlueprint,
  rating: Rating,
  deps: CompositingDeps,
  opts: CompositingOpts = {},
): Promise<CompositingOutcome> {
  const advisories: string[] = [];
  const trace: Array<{ name: 'semantic_enrich' | 'writer_loop'; ms: number }> = [];
  const maxCorrections = opts.maxCorrections ?? 2;

  // audit P1：审计前预热 nl_tag_overlap 向量缓存（嵌入异步、审计同步，接缝拆两半）。
  // 故障静默——未缓存对 sim=undefined，audit 自然落入词面路径。
  const prewarmOverlap = async (o: WriterOutput): Promise<void> => {
    if (!deps.vectorPrewarm) return;
    try {
      await deps.vectorPrewarm(
        o.nl,
        o.tags.map((t) => t.text),
      );
    } catch (error) {
      rethrowIfCancelled(error);
      /* prewarm 故障不阻塞审计 */
    }
  };
  const auditOpts = () => ({
    ...(deps.verifyTag ? { verifyTag: deps.verifyTag } : {}),
    ...(deps.vectorSim ? { vectorSim: deps.vectorSim } : {}),
    rating,
    ...(opts.minTags !== undefined ? { minTags: opts.minTags } : {}),
  });

  // S2 扩写（2026-11-24 captain M1：plan.enrich.depth='lean' → 跳过 S2，v0 直通 writer；
  // 专门 advisory 区别于 no_runner 降级）
  const lean = opts.plan?.enrich.depth === 'lean';
  const tEnrich = performance.now();
  const enriched = lean
    ? { v1: v0, advisories: ['enrich_skipped:captain_lean'] }
    : await runSemanticEnrich(v0, { runner: deps.enrichRunner, recommendations: opts.recommendations });
  advisories.push(...enriched.advisories);
  const v1 = enriched.v1;
  trace.push({ name: 'semantic_enrich', ms: performance.now() - tEnrich });

  // blueprint-depth-v2：结构化纵深确定性渲染（零 LLM）。放在 enrich 之后——扩写可能补
  // style_hints，预设解析以终稿为准。advisory 一律透传，任何解析失败都不阻塞出稿（fail-soft）。
  const depth: DepthRender = renderDepth(v1, deps.stylePresets ?? [], rating);
  advisories.push(...depth.advisories);

  let corrections = 0;
  let writerOut: WriterOutput | undefined;
  let gates: CompositingGate[] = [];
  let auditor: AuditorVerdict | undefined;
  let auditorFeedback: string[] = [];
  let fallbackUsed = false;
  const t0 = performance.now();

  const runAuditor = async (out: WriterOutput): Promise<void> => {
    auditor = undefined;
    auditorFeedback = [];
    if (!deps.auditorRunner) return; // judge_mode=off 语义：仅机器门
    try {
      const v = parseAuditorVerdict(await deps.auditorRunner(buildAuditorPrompt(v1, out)));
      auditor = v;
      auditorFeedback = v.findings
        .filter((f) => f.severity === 'major' || f.severity === 'blocker')
        .map((f) => `[${f.severity}/${f.dimension}] ${f.problem} → 修：${f.requiredFix}`);
    } catch (e) {
      rethrowIfCancelled(e);
      advisories.push(`auditor_skipped:${(e as Error).message.slice(0, 120)}`);
    }
  };

  /** S5 修复：返回 true = 修复产物已就绪进入下一轮审核 */
  const runRepair = async (current: WriterOutput): Promise<boolean> => {
    corrections++;
    const gateViolations = gates
      .filter((g) => g.severity === 'critical' || g.severity === 'important')
      .map((g) => `${g.rule}(${g.severity}): ${g.detail}`);
    const repairRunner = deps.repairRunner;
    if (repairRunner === undefined) {
      // 无 pm-repairer（含 judge_mode=off 场景外的降级装配）：无修复通道 → 终止
      advisories.push('repair_unavailable:no_runner');
      return false;
    }
    let raw: string;
    try {
      raw = await repairRunner(
        buildRepairPrompt({ bp: v1, draft: current, round: corrections, maxRounds: maxCorrections, gateViolations, auditorFindings: auditorFeedback }),
      );
    } catch (e) {
      rethrowIfCancelled(e);
      advisories.push(`repair_failed:${(e as Error).message.slice(0, 120)}`);
      return false;
    }
    try {
      writerOut = parseRepairOutput(raw);
      return true;
    } catch (e) {
      // 2026-11-24 根因①：解析失败回喂重试——把契约违规原文回给 repairer 重写一次，不再直接判死
      const parseError = (e as Error).message.slice(0, 300);
      advisories.push(`repair_parse_failed:${parseError.slice(0, 120)}`);
      try {
        const retryRaw = await repairRunner(
          `${buildRepairPrompt({ bp: v1, draft: current, round: corrections, maxRounds: maxCorrections, gateViolations, auditorFindings: auditorFeedback })}\n\n【重试（硬性）】上一轮修复输出违反输出契约（程序解析失败）：${parseError}\n重新输出：严格按 output_contract 输出裸 JSON 对象，不要任何解释或包裹文字。`,
        );
        writerOut = parseRepairOutput(retryRaw);
        advisories.push('repair_parse_retry:ok');
        return true;
      } catch (e2) {
        rethrowIfCancelled(e2);
        advisories.push(`repair_parse_retry_failed:${(e2 as Error).message.slice(0, 120)}`);
        return false;
      }
    }
  };

  // S3 成文（writer 只跑一次；修复由独立 pm-repairer 承担，A4）
  let raw: string | undefined;
  const writerRun = deps.writerRunner;
  if (writerRun) {
    try {
      raw = await writerRun(buildWriterPrompt(v1, depth));
    } catch (e) {
      rethrowIfCancelled(e);
      advisories.push(`writer_failed:${(e as Error).message.slice(0, 120)}`);
    }
  } else {
    advisories.push('writer_fallback_used:no_runner');
  }
  let parsedOk = false;
  if (raw !== undefined) {
    try {
      writerOut = parseWriterOutput(raw);
      parsedOk = true;
    } catch (e) {
      // 2026-11-24 根因①：解析失败回喂重试——把契约违规原文回给 writer 重写一次（S3 主循环同款）
      const parseError = (e as Error).message.slice(0, 300);
      advisories.push(`writer_parse_failed:${parseError.slice(0, 120)}`);
      if (writerRun) {
        try {
          const retryRaw = await writerRun(
            `${buildWriterPrompt(v1, depth)}\n\n【重试（硬性）】上一轮的输出没能被程序解析成契约结构（这是解析失败，不是内容评审结论）：${parseError}\n保留上一轮已经做出的取舍，重新输出一次：严格按 output_contract 给出裸 JSON 对象，不要解释、不要 Markdown 包裹、不要前后缀文字。`,
          );
          writerOut = parseWriterOutput(retryRaw);
          parsedOk = true;
          advisories.push('writer_parse_retry:ok');
        } catch (e2) {
          rethrowIfCancelled(e2);
          advisories.push(`writer_parse_retry_failed:${(e2 as Error).message.slice(0, 120)}`);
        }
      }
    }
  }
  if (!parsedOk) {
    // D7 fail-open：确定性回退出稿，闭环终止
    writerOut = deterministicCompose(v1, deps.search, depth);
    fallbackUsed = true;
    advisories.push('writer_fallback_used');
    await prewarmOverlap(writerOut);
    gates = auditCompositing(writerOut, v1, auditOpts());
  } else {
    // S4 双轨审核 ∥ S5 修复循环：机器门 ∥ 审计 LLM（每轮必跑，A3——废除 critical 跳审）
    while (true) {
      await prewarmOverlap(writerOut as WriterOutput);
      gates = auditCompositing(writerOut as WriterOutput, v1, auditOpts());
      const critical = gates.filter((g) => g.severity === 'critical');
      await runAuditor(writerOut as WriterOutput);
      const auditorFailed = auditor?.verdict === 'needs_revision';

      if (critical.length === 0 && !auditorFailed) break;
      if (corrections >= maxCorrections) {
        advisories.push('loop_exhausted:true');
        break;
      }

      // S5 修复（独立 pm-repairer，A4）；修复产物回到本循环顶部重跑 S4
      const repaired = await runRepair(writerOut as WriterOutput);
      if (!repaired) {
        advisories.push('loop_exhausted:true');
        break; // repair 失败/不可用 → 保留当前产物，交由末尾 D7 判定
      }
    }
  }
  trace.push({ name: 'writer_loop', ms: performance.now() - t0 });

  // D7 fail-open（spec §7「任何情况下不空手出稿」）：耗尽/失败后仍含 critical →
  // 确定性回退出稿（真实会话 gen_1789521620450 实证：耗尽后 ok=false 且 result 被丢，违反 D7）
  const hasCritical = gates.some((g) => g.severity === 'critical');
  if (!fallbackUsed && hasCritical) {
    writerOut = deterministicCompose(v1, deps.search, depth);
    fallbackUsed = true;
    advisories.push('writer_fallback_used');
    await prewarmOverlap(writerOut);
    gates = auditCompositing(writerOut, v1, auditOpts());
  }

  // 2026-12-01 I1 兜底诚实化（第一性原理公理乙：保真或显式失败）——
  // ok 从「有产物」改为「产物可用」的验收语义：兜底稿、含 critical 门、或 auditor 终判
  // needs_revision 的稿子一律 ok=false。半成品仍随行（envelope 保 result + gates + advisories
  // 全量可见），但不再让 fallbackUsed 短路验收——兜底稿的门值在上方已对真稿重审，真值上报。
  const finalWriterOut = writerOut as WriterOutput; // 循环不变式：break 前必已赋值（解析失败/耗尽走 fallback 分支）
  const ok = !fallbackUsed && gates.every((g) => g.severity !== 'critical') && auditor?.verdict !== 'needs_revision';
  const positive = assemblePositive(finalWriterOut, rating);
  // 负面三分区（spec §2.4）：global 硬模板之后接蓝图 global，style 合并预设负向，
  // subject 合并蓝图 subject 与旧版 negative_hints（向后兼容：旧蓝图没有 negative 对象）。
  const negative = assembleNegative(finalWriterOut, {
    style: [...(v1.core.style !== undefined ? depth.negativeCandidates : []), ...(v1.negative?.style ?? [])],
    subject: [...(v1.negative?.subject ?? []), ...v1.negative_hints],
    global: v1.negative?.global ?? [],
  });

  // 2026-12-01 I1：quality 与 ok 同源（不再有独立 terminalOk 判据）——
  // 回退=fallback；验收通过=passed；仍卡问题（loop_exhausted / auditor needs_revision 终态 /
  // 无 runner 且无兜底可用）=degraded（此时 ok=false）。corrections 仍只在字段里供观测。
  return {
    ok,
    quality: fallbackUsed ? 'fallback' : ok ? 'passed' : 'degraded',
    positive,
    negative,
    gates,
    // 2026-11-24：advisories 去重（真实会话同一 advisory 重复输出 2-4 次，纯噪声）。
    // 保留首次出现顺序；重复次数信息已在 enrich_path_violation:N 等计数型 advisory 里。
    advisories: [...new Set(advisories)],
    corrections,
    fallbackUsed,
    v1,
    ...(auditor !== undefined ? { auditor } : {}),
    auditorFeedback,
    trace,
  };
}
