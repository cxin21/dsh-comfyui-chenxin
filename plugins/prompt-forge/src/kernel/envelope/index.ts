import type { AuditReport } from '../types.js';
import { serializeReport } from '../audit/report.js';
import type { StageResult } from '../stage/types.js';
import { getDialect } from '../dialect/registry.js';

/**
 * target 的默认 slot 提示。
 *
 * §2.2 硬约束：kernel 不得按模型名字面量分支。此处改为查方言注册表——
 * `DialectContract.targetSlotHint` 是各 pack 自己声明的字段（anima='t2i.prompt'、
 * h3='t2v.prompt'），未注册的 target（如 sd/generic）回落到通用提示。
 * 该函数仅在「方言未注册」的失败分支被调用（正常路径由 run-stage 直接读方言值）。
 */
export function targetSlotHint(target: string): string {
  return getDialect(target)?.targetSlotHint ?? 'generic.prompt';
}

export type NextAction = 'retry_input' | 'auto_repair' | 'manual' | 'advisory_only' | 'ok';

export interface RepairHint {
  field: string;
  fix: string;
}

/** critical 契约闸门（spec §11：retry_input 可自动归因的确定性规则集） */
const CONTRACT_GATE_RULES = new Set([
  'max_shots',
  'parse_request',
  'duration_range',
  'ref_count',
  'field_order',
  'cut_timestamps',
  'char_budget',
]);

/**
 * 失败语义判定（计划 Task 3 修正版，消除死分支）：
 * - stage.ok 且无 advisories → 'ok'
 * - stage.ok 但有 advisories → 'advisory_only'
 * - 非 ok 且 opts.repaired === true（引擎 Level 1/2 已实际修复过）→ 'auto_repair'
 * - 非 ok 且有 loop_exhausted:true advisory → 'manual'
 * - 非 ok 含 critical 契约闸门 → 'retry_input'（调用方附 repair_hints）
 * - 其余非 ok → 'manual'（无法自动归因）
 */
export function computeNextAction(
  stage: StageResult,
  opts?: { repairHints?: RepairHint[]; repaired?: boolean },
): NextAction {
  if (stage.ok) {
    return stage.advisories.length > 0 ? 'advisory_only' : 'ok';
  }
  if (opts?.repaired === true) return 'auto_repair';
  if (stage.advisories.some((a) => a.includes('loop_exhausted'))) return 'manual';
  if (stage.gates.some((g) => g.severity === 'critical' && CONTRACT_GATE_RULES.has(g.rule))) {
    return 'retry_input';
  }
  return 'manual';
}

/**
 * P1 Envelope 唯一组装点（Task 4 定案：audit 收敛为 legacy 形状 {passed, gates, budget?}；
 * assumptions/advisories 不再入 audit 对象——顶层 advisories 是唯一读取点）：
 * { ok, ...(ok ? {result} : {}), audit:{passed, gates, ...(budget?{budget}:{})}, assumptions:[...stage.assumptions], advisories:[...stage.advisories, ...trail], target_slot_hint }
 * Task 3（spec §11）：顶层加 next_action 与可选 repair_hints（由调用方传 computeNextAction 的结果，repaired 由 Level 1/2 实际修复后置 true）。
 */
export interface EnvelopeObservability {
  corrections?: number;
  loopExhausted?: boolean;
  joyExtraFiltered?: boolean;
  sanitizeChanged?: boolean;
  continueRounds?: number;
  continueWarnings?: string[];
  /** 各管线阶段耗时（ms）；内核 trace 摘要，供 GUI/模型可见性 */
  traceStages?: Array<{ name: string; ms: number }>;
  /** Task 10 蓝图管线：美学扩展记录（§7.1 改写/自检 advisory） */
  expansions?: string[];
  /** Task 10 蓝图管线：Level 1/2 修复记录（如 duration_3→4） */
  repairs?: string[];
  /** F5（三期 Task 4）：canonical 替换计数——独立新字段，不与 corrections（修正闭环轮次）混淆 */
  canonicalSubstitutions?: number;
  /** F5：canonical 替换对（`原片段→新tag`，来自 compile result T1 字段）；无替换为空数组 */
  substitutions?: string[];
  /** A6（外部基准 2026-09）：design_notes 设计说明投影（anima segments 槽位汇总，零 LLM） */
  designNotes?: string[];
  /**
   * M5-T2（D4/D9，design §2.4 envelope 增量①）：默认路径蓝图形态痕迹（T1R 验收草案「envelope
   * 出现 blueprint 痕迹」载体）。仅蓝图载体出现（runEnrich 跳过/修复轮锚定/落库计数一屏可见）；
   * slots 形态（含 rollback）不产出该字段。F2：顶层条件键 blueprint_id（落库成功时）由编排层装配，
   * 不在本接口。
   */
  blueprint?: {
    form: 'blueprint' | 'slots';
    media?: string;
    missing_count?: number;
    expansions_count?: number;
    repairs_count?: number;
    anchor_rounds?: number;
  };
  /** 2026-09-17 agentic 管线（spec）：compositing 形态痕迹（A1 检索层已废除） */
  compositing?: {
    form: 'semantic';
    writer_retries: number;
    fallback_used: boolean;
    /** 审计 LLM 本轮裁决（pass/needs_revision/skipped） */
    auditor: string;
  };
  /**
   * 2026-11-22（LLM 工作流层）：逐角色节点的执行 trace。
   * 一条流水线 = 若干节点（intent / enrich / writer / auditor / repairer / critic …），
   * 每个节点记录：角色、实际执行器（direct / subagent-v2 / subagent）、耗时、尝试次数、失败分类。
   * 这是「角色化 LLM 团队」的第一手可观测证据——谁在跑、用哪种形态、失败在哪。
   */
  workflow?: {
    nodes: Array<{
      id: string;
      role: string;
      executor: string;
      ok: boolean;
      ms: number;
      attempts: number;
      error?: { code: string; message: string };
    }>;
    totalMs: number;
  };
}

export interface EnvelopeNextAction {
  next_action: NextAction;
  repair_hints?: RepairHint[];
}

export function assembleEnvelope(
  stage: StageResult,
  trail?: string[],
  observability?: EnvelopeObservability,
  dialectTopLevel?: Record<string, unknown>,
  nextAction?: EnvelopeNextAction,
): string {
  const audit = {
    passed: stage.ok,
    gates: stage.gates,
    ...(stage.budget !== undefined ? { budget: stage.budget } : {}),
  };
  // 2026-12-01 I1 result 保真：ok=false 也附加非空 result（半成品/兜底稿随行）。
  // 消费方以 ok/audit.passed 判收，不再因一个布尔把产物整段丢掉
  // （gen_1789521620450 事故：耗尽后 ok=false 且 result 被丢，违反 D7「不空手出稿」）。
  // 空产物（空对象/null）不附——那时「保真」没有内容可保。
  // 注：StageResult.result 类型是 Record<string, unknown>，无字符串分支；
  // 「对象」判定天然覆盖它（Object.keys 空即视为空）。null 边界单独保留。
  const resultIsEmpty =
    stage.result === undefined ||
    stage.result === null ||
    (typeof stage.result === 'object' && Object.keys(stage.result).length === 0);
  const envelope: Record<string, unknown> = {
    ok: stage.ok,
    ...(resultIsEmpty ? {} : { result: stage.result }),
    audit,
    assumptions: stage.assumptions,
    // 2026-11-24：advisories 统一去重——compositing/blueprint/slots 各分支的 trail 与 stage.advisories
    // 都携带同源条目（如 enrich_skipped），assembleEnvelope 是唯一合并点，在此 Set 去重保序
    advisories: [...new Set([...stage.advisories, ...(trail ?? [])])],
    target_slot_hint: stage.targetSlotHint,
    // Task 3：next_action / repair_hints 透传（调用方 computeNextAction 结果；字段顺序保持稳定）
    ...(nextAction !== undefined ? nextAction : {}),
    ...(observability !== undefined ? { observability } : {}),
    // G2：方言顶层投影（如 anima phase_status）最后合并——方言键不被基础键覆盖，h3 不传则无变化
    ...(dialectTopLevel ?? {}),
  };
  return serializeReport(envelope as unknown as AuditReport);
}
