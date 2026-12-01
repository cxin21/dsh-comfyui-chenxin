import { basename } from 'node:path';
import type { PackDeps, PackGate, PackInput, PackOutcome } from '../../../kernel/pack/types.js';
import type { StageResult } from '../../../kernel/stage/types.js';
import type { PackTeamPlan } from '../../../kernel/team/plan.js';
import { runTeamPlan, type TeamOutcome } from '../../../kernel/team/coordinator.js';
import { auditKrea } from '../audit/index.js';
import { compileKrea, validateKreaOptions, type CompiledKreaPrompt } from '../dialect/index.js';
import { buildWriterTask } from '../agents/writer.js';

export interface KreaResult extends CompiledKreaPrompt {
  authoring: 'prompt-text-only';
}

/**
 * Krea 2 的团队拓扑：一跳。
 *
 * 「拓扑按 pack 定」的第一性原理在最小的 pack 上最明显——Krea 2 只需要一个人把
 * 图像描述写成提示词正文，参数拼接、合法性校验、审计全在确定性代码里。给它套五跳
 * 只会让三个角色编不存在的事，并多付三次 LLM 往返。
 */
export const KREA2_TEAM: PackTeamPlan = {
  hops: [{ hop: 1, role: 'writer' }],
};

function toStageResult(
  ok: boolean,
  result: Readonly<Record<string, unknown>>,
  gates: readonly PackGate[],
  advisories: readonly string[],
): StageResult {
  return {
    ok,
    result,
    gates: gates.map((gate) => ({ ...gate, target: 'krea2' })),
    advisories: [...advisories],
    assumptions: [],
    targetSlotHint: 't2i.prompt',
  };
}

function failure(rule: string, detail: string, trace?: readonly { name: string; ms: number }[]): PackOutcome<KreaResult> {
  const gates: PackGate[] = [{ rule, severity: 'critical', detail, source: 'packs/krea2/pipeline', target: 'krea2' }];
  const advisories: string[] = [];
  const result: KreaResult = { text: '', prompt: '', options: {}, exclusions: [], authoring: 'prompt-text-only' };
  return {
    ok: false,
    result,
    authorRecord: {
      stage: toStageResult(false, {}, gates, advisories),
      topLevel: { authoring: 'prompt-text-only', quality: 'failed' },
      repairRounds: 0,
      enrich: 0,
    },
    status: 'failed',
    gates,
    advisories,
    ...(trace === undefined ? {} : { trace }),
  };
}

/**
 * 团队失败 → pack 失败。规则名沿用团队层的原样（`team_hop_timeout` /
 * `artifact_checksum` …），因为 envelope 的 gates 是给人看的诊断面，
 * 把 `team_hop_timeout` 压成笼统的 `writer_failed` 会丢掉「是超时还是写坏」这一层。
 */
function teamFailure(outcome: TeamOutcome, trace: readonly { name: string; ms: number }[]): PackOutcome<KreaResult> {
  if (outcome.aborted) return failure('cancelled', 'Prompt authoring was cancelled while the team was running.', trace);
  const first = outcome.gates[0];
  if (first !== undefined) return failure(first.rule, first.detail, trace);
  return failure('team_incomplete', 'The writer hop did not reach an accepted artifact.', trace);
}

function extractPrompt(output: string): string {
  const trimmed = output.trim();
  if (!trimmed) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && 'prompt' in parsed && typeof (parsed as { prompt?: unknown }).prompt === 'string') {
      return (parsed as { prompt: string }).prompt.trim();
    }
  } catch { /* The role is also permitted to return the prompt body as plain text. */ }
  let body = trimmed;
  if (body.startsWith('```')) {
    const firstLineEnd = body.indexOf(String.fromCharCode(10));
    body = firstLineEnd < 0 ? body.slice(3) : body.slice(firstLineEnd + 1);
  }
  if (body.endsWith('```')) body = body.slice(0, -3);
  return body.trim();
}

function toGates(gates: ReturnType<typeof auditKrea>): PackGate[] {
  return gates.map((gate) => ({ rule: gate.rule, severity: gate.severity, detail: gate.detail, source: gate.source ?? 'packs/krea2/audit', target: gate.target }));
}

/**
 * Krea 2 出稿：校验入参 → 团队协调器跑一跳 writer → 编译参数 → 审计。
 *
 * 与改造前的差别只在中间那一步：以前是「调一次 runAgent，拿到字符串，信它」；
 * 现在是「起一次团队，writer 的正文落成盘上的 md，宿主复算校验和、校验契约，
 * 通过才 accepted」。前半段（入参校验、不伪造）与后半段（编译、审计、advisories）
 * 逐字未变。
 */
export async function runKreaPipeline(input: PackInput, deps: PackDeps): Promise<PackOutcome<KreaResult>> {
  const started = Date.now();
  const brief = input.input?.trim();
  if (!brief) return failure('input_required', 'A non-empty image description is required.');
  const optionsBag = input.options ?? {};
  const rawOptions = optionsBag.krea2 ?? optionsBag;
  const checkedOptions = validateKreaOptions(rawOptions);
  if (checkedOptions.error) return failure('invalid_options', checkedOptions.error);
  const options = checkedOptions.options ?? {};
  if (deps.signal?.aborted) return failure('cancelled', 'Prompt authoring was cancelled before the writer ran.');
  if (!deps.runAgent) return failure('agent_runner_unavailable', 'Krea 2 prompt writing requires the generic pack-role runner (PackDeps.runAgent); no prompt was fabricated.');
  if (!deps.runDir) {
    return failure('team_run_dir_unavailable', 'Krea 2 runs on the team coordinator and needs PackDeps.runDir (one directory per prompt_author run); no prompt was fabricated.');
  }
  const runAgent = deps.runAgent;
  const runDir = deps.runDir;

  const taskText = buildWriterTask({ input: brief, data: {}, options: { ...options } as Readonly<Record<string, unknown>> });
  const outcome = await runTeamPlan(
    {
      spawnRole: async (role, task) => {
        const hopStartedAt = Date.now();
        const output = await runAgent(role, task);
        return { output, ms: Date.now() - hopStartedAt };
      },
      runDir,
      pack: 'krea2',
      input: brief,
      signal: deps.signal,
      clock: () => Date.now(),
      buildTask: () => taskText,
    },
    KREA2_TEAM,
    basename(runDir),
  );

  const teamTrace = { name: 'krea2.team', ms: outcome.totalMs };
  if (!outcome.ok) {
    deps.trace?.(teamTrace.name, teamTrace.ms);
    return teamFailure(outcome, [teamTrace]);
  }

  const drafted = extractPrompt(outcome.artifacts.get(1) ?? '');
  if (deps.signal?.aborted) return failure('cancelled', 'Prompt authoring was cancelled after the writer returned.');
  if (!drafted) return failure('writer_empty', 'The writer returned no prompt text.');

  let compiled: CompiledKreaPrompt;
  try {
    compiled = compileKrea({ prompt: drafted, options });
  } catch (error) {
    return failure('invalid_options', error instanceof Error ? error.message : String(error));
  }
  const gates = toGates(auditKrea(compiled));
  const ok = gates.every((gate) => gate.severity !== 'critical');
  const ms = Date.now() - started;
  deps.trace?.('krea2.author', ms);
  const advisories = [
    'Authored prompt text only; no Krea account, job queue, or image-generation service was contacted.',
    'Interface controls (aspect ratio, resolution, variant, style strength, seed, references) are returned beside the text and must be set by hand in Krea 2.',
  ];
  const result: KreaResult = { ...compiled, authoring: 'prompt-text-only' };
  const repairRounds = Math.max(0, ...outcome.hops.map((hop) => hop.round - 1));
  return {
    ok,
    result,
    authorRecord: {
      stage: toStageResult(ok, { ...result }, gates, advisories),
      topLevel: { authoring: 'prompt-text-only', quality: gates.length ? 'degraded' : 'passed' },
      repairRounds,
      enrich: 0,
    },
    status: ok ? 'completed' : 'failed',
    gates,
    advisories,
    trace: [teamTrace, { name: 'writer_compile_audit', ms }],
  };
}
