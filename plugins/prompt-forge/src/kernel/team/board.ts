/**
 * 任务板（spec 2026-12-01-agent-team-rewrite-design §4）。
 *
 * 自持 md 作单一真相，**不用宿主 agentTeams 服务**：它的 TeamTaskStatus 只有
 * pending/in_progress/completed/deleted 四态，装不下 produced/accepted/rejected/parked
 * 这套「产物存在但未验收」的中间态，且它绑 Lead 会话日志——两处真相必然打架。
 *
 * 板面每次整份重写（tmp + rename，原子），事件流只追加（审计用）。
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { RunBudget } from './budget.js';
import type { PackTeamPlan } from './plan.js';

export type HopState =
  | 'pending'
  | 'running'
  | 'produced'
  | 'accepted'
  | 'rejected'
  | 'parked'
  | 'done'
  | 'failed';

export interface HopTicket {
  readonly hop: number;
  readonly role: string;
  readonly optional: boolean;
  readonly maxRounds: number;
  state: HopState;
  round: number;
  /** 本轮产物文件相对 run 目录的路径。 */
  artifact?: string;
  ms: number;
  reason?: string;
}

export interface Board {
  readonly runId: string;
  readonly pack: string;
  readonly budgetMs: number;
  readonly hops: HopTicket[];
  version: number;
}

/** 允许的状态转移。任何不在表里的转移都是 bug，直接抛错。 */
const TRANSITIONS: Readonly<Record<HopState, readonly HopState[]>> = {
  pending: ['running', 'parked', 'failed'],
  running: ['produced', 'rejected', 'parked', 'failed'],
  produced: ['accepted', 'rejected', 'parked', 'failed'],
  accepted: ['pending', 'done'],
  rejected: ['pending', 'parked', 'failed'],
  parked: ['pending', 'failed'],
  done: [],
  failed: [],
};

export function canTransition(from: HopState, to: HopState): boolean {
  return TRANSITIONS[from].includes(to);
}

export const TERMINAL_STATES: readonly HopState[] = ['accepted', 'done', 'parked', 'failed'];

export function createBoard(plan: PackTeamPlan, runId: string, budget: RunBudget): Board {
  return {
    runId,
    pack: '',
    budgetMs: budget.totalMs,
    version: 0,
    hops: plan.hops.map((spec) => ({
      hop: spec.hop,
      role: spec.role,
      optional: spec.optional === true,
      maxRounds: spec.maxRounds ?? 1,
      state: 'pending',
      round: 1,
      ms: 0,
    })),
  };
}

export interface HopEvent {
  readonly hop: number;
  readonly to: HopState;
  readonly ms?: number;
  readonly artifact?: string;
  readonly reason?: string;
  /** rejected → pending 时是否推进轮次（缺省 true）。 */
  readonly advanceRound?: boolean;
}

/**
 * 纯函数：把一条事件应用到板上，返回新板（不改入参）。
 * 非法转移抛错——板子是唯一真相，静默修正会掩盖编排 bug。
 */
export function applyHopEvent(board: Board, ev: HopEvent): Board {
  const idx = board.hops.findIndex((t) => t.hop === ev.hop);
  if (idx === -1) throw new Error(`board: 未知 hop ${ev.hop}`);
  const current = board.hops[idx] as HopTicket;
  if (!canTransition(current.state, ev.to)) {
    throw new Error(`board: hop ${ev.hop} 非法转移 ${current.state} → ${ev.to}`);
  }
  const next: HopTicket = {
    ...current,
    state: ev.to,
    ms: ev.ms ?? current.ms,
    artifact: ev.artifact ?? current.artifact,
    // reason 只在给出时覆盖；转移成功时清掉旧失败原因。
    reason: ev.reason ?? (ev.to === 'accepted' || ev.to === 'produced' ? undefined : current.reason),
  };
  if (ev.to === 'pending' && ev.advanceRound !== false) {
    next.round = current.round + 1;
  }
  const hops = board.hops.map((t) => (t.hop === ev.hop ? next : t));
  return { ...board, hops, version: board.version + 1 };
}

/** 所有非可选 hop 都已 accepted 时整次出稿成功。 */
export function isComplete(board: Board): boolean {
  return board.hops.every((t) => t.state === 'accepted' || t.state === 'done' || t.state === 'parked');
}

export function boardFailures(board: Board): HopTicket[] {
  return board.hops.filter((t) => t.state === 'failed' || t.state === 'parked');
}

export function boardPath(runDir: string): string {
  return join(runDir, 'board.md');
}

function renderBoard(board: Board): string {
  const lines: string[] = [
    '# 任务板',
    '',
    `run: ${board.runId}`,
    `pack: ${board.pack}`,
    `budget_ms: ${board.budgetMs}`,
    `version: ${board.version}`,
    '',
    '| hop | role | round | state | ms | artifact | note |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const t of board.hops) {
    lines.push(
      `| ${t.hop} | ${t.role} | ${t.round} | ${t.state} | ${t.ms} | ${t.artifact ?? '-'} | ${t.reason ?? '-'} |`,
    );
  }
  return lines.join('\n') + '\n';
}

/** 整份重写（tmp + rename）。调用方负责串行——本板一次出稿只允许一个写者。 */
export async function writeBoardAtomically(runDir: string, board: Board): Promise<void> {
  const target = boardPath(runDir);
  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  await writeFile(tmp, renderBoard(board), 'utf8');
  await rename(tmp, target);
}

/** 事件流：只追加，不重写。 */
export async function appendEvent(runDir: string, ev: HopEvent & { at: string }): Promise<void> {
  const target = join(runDir, 'events.jsonl');
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(ev) + '\n', { encoding: 'utf8', flag: 'a' });
}

/** 从板面回读（用于中断后接着看，不重建状态机）。 */
export async function readBoard(runDir: string): Promise<string> {
  return readFile(boardPath(runDir), 'utf8');
}
