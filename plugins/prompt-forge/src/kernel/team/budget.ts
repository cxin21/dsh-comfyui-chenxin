/**
 * 一次出稿的总预算（spec 2026-12-01-agent-team-rewrite-design §3.1 / §6）。
 *
 * 旧链路的浪费不是「模型慢」，是「一个 hop 顶满一个固定常数再重派一次」：
 * 实测 anima 单次 848332ms 里 601846ms（71%）是两次 300s 超时全废。这里的
 * 规则把「超时」变成**单次有界失败且不重派**，waste 上限因此等于一次 hopCap，
 * 与模型快慢无关。
 */

/** 默认总预算。五跳 × 单跳上限之外还留 reserve，见 `hopCapMs` 的钳制。 */
export const DEFAULT_RUN_BUDGET_MS = 180_000;
/** 收尾余量：留给落盘、校验、板面重写，绝不留给下一个 hop。 */
export const DEFAULT_RESERVE_MS = 15_000;
/** 单跳上限。超过即判该跳失败，不重派。 */
export const DEFAULT_HOP_CAP_MS = 90_000;
/** fast 失败允许重派的消耗比例上限——花掉剩余预算 30% 以上就不再重派。 */
export const RETRY_SPEND_RATIO = 0.3;

export interface RunBudget {
  readonly totalMs: number;
  readonly reserveMs: number;
  readonly hopCapMs: number;
}

export interface RunBudgetConfig {
  readonly budgetMs?: number;
  readonly reserveMs?: number;
  readonly hopCapMs?: number;
}

/** 环境变量覆盖（与旧 `PM_SUBAGENT_TIMEOUT_MS` 同族命名）。 */
export const ENV_RUN_BUDGET_MS = 'PM_RUN_BUDGET_MS';
export const ENV_HOP_CAP_MS = 'PM_HOP_CAP_MS';

function readPositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.floor(n);
}

/**
 * 解析一次出稿的预算。
 *
 * 优先级：显式 config > 环境变量 > 缺省。`hopCapMs` 一律钳制到
 * `totalMs - reserveMs`，保证单跳不可能吃掉收尾余量。
 */
export function resolveRunBudget(
  cfg: RunBudgetConfig = {},
  env: NodeJS.ProcessEnv = process.env,
): RunBudget {
  const totalMs =
    cfg.budgetMs ?? readPositiveInt(env[ENV_RUN_BUDGET_MS]) ?? DEFAULT_RUN_BUDGET_MS;
  const reserveRaw = cfg.reserveMs ?? DEFAULT_RESERVE_MS;
  // reserve 不能吃掉整个预算：至少给 hop 留 1ms，剩下才叫 reserve。
  const reserveMs = Math.max(0, Math.min(Math.floor(reserveRaw), totalMs - 1));
  const usable = totalMs - reserveMs;
  const hopRaw = cfg.hopCapMs ?? readPositiveInt(env[ENV_HOP_CAP_MS]) ?? DEFAULT_HOP_CAP_MS;
  const hopCapMs = Math.max(1, Math.min(Math.floor(hopRaw), usable));
  return { totalMs, reserveMs, hopCapMs };
}

/** 已花掉的毫秒数之外还剩多少可用（已扣 reserve）。负数归零。 */
export function remainingUsableMs(budget: RunBudget, spentMs: number): number {
  return Math.max(0, budget.totalMs - budget.reserveMs - Math.max(0, spentMs));
}

/**
 * 下一个 hop 的截止毫秒数（相对本次运行的起点）。
 *
 * `spentMs` 是本次运行已经花掉的毫秒数，返回值是「现在起还有多久」的上限：
 * 取 `hopCapMs` 与剩余可用量的较小者。返回 0 表示不该再起 hop。
 */
export function hopDeadlineMs(budget: RunBudget, spentMs: number): number {
  const usable = remainingUsableMs(budget, spentMs);
  if (usable <= 0) return 0;
  return Math.min(budget.hopCapMs, usable);
}

export type HopFailureKind = 'fast' | 'timeout';

export interface HopFailure {
  readonly kind: HopFailureKind;
  /** 这次失败实际花掉的毫秒数。 */
  readonly ms: number;
}

/**
 * 失败后是否值得重派。
 *
 * 规则（设计文档 §3.1）：只有 fast 失败、且这次消耗不到剩余可用预算的 30%
 * 才重派；timeout 一律不重派——重派一个已知会超时的 hop 就是 waste 的来源。
 */
export function shouldRetry(failure: HopFailure, budget: RunBudget, spentMs: number): boolean {
  if (failure.kind === 'timeout') return false;
  const usable = remainingUsableMs(budget, spentMs);
  if (usable <= 0) return false;
  return failure.ms < usable * RETRY_SPEND_RATIO;
}
