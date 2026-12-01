/**
 * 协调器（spec 2026-12-01-agent-team-rewrite-design §2.1 / §3.1）。
 *
 * 每任务一个团队、串行跑完跳表、**全程不调 LLM**：它只做四件事——取一张 ready 票、
 * 起一个角色会话、把回包当正文落成产物、用确定性校验决定 accept 还是 reject。
 * 「做完了没」由盘上产物回答，不由会话回包自述回答。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { PackGate } from '../pack/types.js';
import {
  appendEvent,
  applyHopEvent,
  boardPath,
  createBoard,
  isComplete,
  writeBoardAtomically,
  type Board,
  type HopState,
  type HopTicket,
} from './board.js';
import {
  hopDeadlineMs,
  remainingUsableMs,
  resolveRunBudget,
  shouldRetry,
  type HopFailureKind,
  type RunBudget,
} from './budget.js';
import { buildArtifact, computeChecksum, validateArtifact, type ArtifactParts } from './artifact.js';
import { validatePlan, type HopSpec, type PackTeamPlan } from './plan.js';

export interface SpawnResult {
  readonly output: string;
  readonly ms: number;
}

export interface TeamDeps {
  /** 起一个角色会话并等它交正文；抛错表示该 hop 失败。 */
  readonly spawnRole: (role: string, taskText: string, budgetMs: number) => Promise<SpawnResult>;
  readonly runDir: string;
  readonly pack: string;
  readonly budget?: RunBudget;
  readonly signal?: AbortSignal;
  readonly clock?: () => number;
  /** 组装该 hop 的任务书；缺省把输入原样给它。 */
  readonly buildTask?: (spec: HopSpec, upstream: ReadonlyMap<number, string>) => string;
  readonly input?: string;
}

export interface TeamHopRecord {
  readonly hop: number;
  readonly role: string;
  readonly state: HopState;
  readonly round: number;
  readonly ms: number;
  readonly artifact: string;
  readonly checksum: string;
}

export interface TeamOutcome {
  readonly ok: boolean;
  readonly runId: string;
  readonly board: Board;
  readonly boardPath: string;
  readonly artifacts: ReadonlyMap<number, string>;
  readonly hops: readonly TeamHopRecord[];
  readonly gates: readonly PackGate[];
  readonly wasteMs: number;
  readonly totalMs: number;
  readonly aborted: boolean;
}

const HOP_FILE = (hop: number, role: string): string =>
  `hop-${String(hop).padStart(2, '0')}-${role}.md`;

function nowIso(clock: () => number): string {
  return new Date(clock()).toISOString();
}

function failureKind(err: unknown): HopFailureKind {
  const kind = (err as { kind?: unknown } | null)?.kind;
  if (kind === 'timeout' || kind === 'fast') return kind;
  const name = (err as { name?: unknown } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  return 'fast';
}

/** 依赖是否已满足（可选跳 parked 也算满足）。 */
function satisfied(board: Board, spec: HopSpec): boolean {
  const deps = spec.consumes;
  if (deps === undefined) {
    return board.hops
      .filter((t) => t.hop < spec.hop)
      .every((t) => t.state === 'accepted' || t.state === 'done' || t.state === 'parked');
  }
  return deps.every((dep) => {
    const t = board.hops.find((h) => h.hop === dep);
    return t !== undefined && (t.state === 'accepted' || t.state === 'done' || t.state === 'parked');
  });
}

// rejected 必须算终态：重派走的是 rejected → pending（主循环里先 commit rejected 再 commit pending），
// 若把 rejected 留在开放集里，被判死且不重试的票会被 nextReady 反复捞起来，再 commit 一次就是非法转移。
function isOpen(t: HopTicket): boolean {
  return t.state === 'pending';
}

function nextReady(board: Board, plan: PackTeamPlan): HopSpec | undefined {
  for (const spec of plan.hops) {
    const t = board.hops.find((h) => h.hop === spec.hop);
    if (t === undefined || !isOpen(t)) continue;
    if (satisfied(board, spec)) return spec;
  }
  return undefined;
}

/**
 * 跑完一份跳表。
 *
 * 失败语义：单跳失败只会让该票 parked（可选跳）或 failed（必需跳），
 * 整次出稿的 `ok` 仍然由「所有必需 hop 是否 accepted」决定——不靠回包。
 */
export async function runTeamPlan(
  deps: TeamDeps,
  plan: PackTeamPlan,
  runId: string,
): Promise<TeamOutcome> {
  const clock = deps.clock ?? (() => Date.now());
  const budget = deps.budget ?? resolveRunBudget();
  const startedAt = clock();
  const gates: PackGate[] = [];
  const artifacts = new Map<number, string>();
  /** 每跳最后一次落盘的产物路径与交付物校验和（rejected 也记，便于回查）。 */
  const records = new Map<number, { file: string; checksum: string }>();
  let wasteMs = 0;

  const planErrors = validatePlan(plan);
  let board: Board = { ...createBoard(plan, runId, budget), pack: deps.pack };

  if (planErrors.length > 0) {
    for (const err of planErrors) {
      gates.push({ rule: 'team_plan_invalid', severity: 'critical', detail: err, source: 'team' });
    }
    return {
      ok: false,
      runId,
      board,
      boardPath: boardPath(deps.runDir),
      artifacts,
      hops: [],
      gates,
      wasteMs: 0,
      totalMs: 0,
      aborted: false,
    };
  }

  await mkdir(deps.runDir, { recursive: true });
  await writeBoardAtomically(deps.runDir, board);

  const commit = async (ev: Parameters<typeof applyHopEvent>[1]): Promise<void> => {
    board = applyHopEvent(board, ev);
    await writeBoardAtomically(deps.runDir, board);
    await appendEvent(deps.runDir, { ...ev, at: nowIso(clock) });
  };

  let aborted = false;
  for (;;) {
    if (deps.signal?.aborted === true) {
      aborted = true;
      break;
    }
    if (isComplete(board)) break;
    const spec = nextReady(board, plan);
    if (spec === undefined) break;

    const spent = clock() - startedAt;
    const hopBudget = hopDeadlineMs(budget, spent);
    if (hopBudget <= 0) {
      await commit({ hop: spec.hop, to: 'failed', reason: '预算耗尽，未再起 hop' });
      gates.push({
        rule: 'team_budget_exhausted',
        severity: 'critical',
        detail: `hop ${spec.hop}（${spec.role}）前预算已耗尽：已用 ${spent}ms / 总 ${budget.totalMs}ms`,
        source: 'team',
      });
      break;
    }

    const ticket = board.hops.find((h) => h.hop === spec.hop) as HopTicket;
    const startedHopAt = clock();
    await commit({ hop: spec.hop, to: 'running' });

    const upstream = new Map<number, string>();
    for (const [hop, text] of artifacts) upstream.set(hop, text);
    const taskText = deps.buildTask?.(spec, upstream) ?? deps.input ?? '';

    let result: SpawnResult | undefined;
    let err: unknown;
    try {
      result = await deps.spawnRole(spec.role, taskText, hopBudget);
    } catch (e) {
      err = e;
    }

    const hopMs = result?.ms ?? Math.max(0, clock() - startedHopAt);
    if (result === undefined) {
      const kind = failureKind(err);
      wasteMs += hopMs;
      const reason = err instanceof Error ? err.message : String(err);
      const file = HOP_FILE(spec.hop, spec.role);
      const text = buildArtifact(
        {
          run: runId,
          pack: deps.pack,
          hop: spec.hop,
          role: spec.role,
          round: ticket.round,
          status: 'error',
          produced_at: nowIso(clock),
          upstream: [...upstream.keys()].map(String),
        },
        { delivery: '', failure: `${kind}: ${reason}` },
      );
      await writeFile(join(deps.runDir, file), text, 'utf8');
      records.set(spec.hop, { file, checksum: computeChecksum('') });
      gates.push({
        rule: `team_hop_${kind}`,
        severity: spec.optional === true ? 'important' : 'critical',
        detail: `hop ${spec.hop}（${spec.role}）${kind} 失败：${reason}`,
        source: 'team',
      });
      await commit({
        hop: spec.hop,
        to: spec.optional === true ? 'parked' : 'failed',
        ms: hopMs,
        artifact: file,
        reason,
      });
      continue;
    }

    const parts: ArtifactParts = { delivery: result.output };
    const file = HOP_FILE(spec.hop, spec.role);
    const text = buildArtifact(
      {
        run: runId,
        pack: deps.pack,
        hop: spec.hop,
        role: spec.role,
        round: ticket.round,
        status: 'ok',
        produced_at: nowIso(clock),
        upstream: [...upstream.keys()].map(String),
      },
      parts,
    );
    await writeFile(join(deps.runDir, file), text, 'utf8');
    records.set(spec.hop, { file, checksum: computeChecksum(result.output) });
    await commit({ hop: spec.hop, to: 'produced', ms: hopMs, artifact: file });

    const hopGates = validateArtifact(text, {
      run: runId,
      pack: deps.pack,
      hop: spec.hop,
      role: spec.role,
      round: ticket.round,
      extra: (p) => plan.assertArtifact?.(p, artifacts) ?? [],
    });

    if (hopGates.length === 0) {
      artifacts.set(spec.hop, result.output);
      await commit({ hop: spec.hop, to: 'accepted', ms: hopMs, artifact: file });
      continue;
    }

    wasteMs += hopMs;
    for (const g of hopGates) gates.push(g);
    const reason = hopGates.map((g) => `${g.rule}: ${g.detail}`).join('; ');
    const retriable =
      ticket.round < ticket.maxRounds &&
      shouldRetry({ kind: 'fast', ms: hopMs }, budget, clock() - startedAt);
    if (retriable) {
      await commit({ hop: spec.hop, to: 'rejected', ms: hopMs, reason });
      await commit({ hop: spec.hop, to: 'pending' });
    } else {
      await commit({
        hop: spec.hop,
        to: spec.optional === true ? 'parked' : 'rejected',
        ms: hopMs,
        reason,
      });
      if (spec.optional !== true) {
        // 必需跳没通过验收：该轮不再继续，整次出稿判失败。
      }
    }
  }

  const required = board.hops.filter((t) => !t.optional);
  const ok = required.every((t) => t.state === 'accepted' || t.state === 'done');
  const totalMs = Math.max(0, clock() - startedAt);

  const hops: TeamHopRecord[] = board.hops.map((t) => {
    const rec = records.get(t.hop);
    return {
      hop: t.hop,
      role: t.role,
      state: t.state,
      round: t.round,
      ms: t.ms,
      artifact: t.artifact ?? '',
      checksum: rec?.checksum ?? '',
    };
  });

  return {
    ok,
    runId,
    board,
    boardPath: boardPath(deps.runDir),
    artifacts,
    hops,
    gates,
    wasteMs,
    totalMs,
    aborted,
  };
}

/** 剩余可用预算的便捷读取（供 pack 侧决定还要不要继续）。 */
export { remainingUsableMs };
