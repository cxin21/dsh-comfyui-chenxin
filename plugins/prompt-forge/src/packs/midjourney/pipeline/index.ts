import type { PackDeps, PackGate, PackInput, PackOutcome } from '../../../kernel/pack/types.js';
import type { StageResult } from '../../../kernel/stage/types.js';
import { auditMidjourney } from '../audit/index.js';
import { compileMidjourney, validateMidjourneyOptions, type CompiledMidjourneyPrompt } from '../dialect/index.js';
import { buildWriterTask } from '../agents/writer.js';

export interface MidjourneyResult extends CompiledMidjourneyPrompt {
  authoring: 'prompt-text-only';
}

function toStageResult(
  ok: boolean,
  result: Readonly<Record<string, unknown>>,
  gates: readonly PackGate[],
  advisories: readonly string[],
): StageResult {
  return {
    ok,
    result,
    gates: gates.map((gate) => ({ ...gate, target: 'midjourney' })),
    advisories: [...advisories],
    assumptions: [],
    targetSlotHint: 't2i.prompt',
  };
}

function failure(rule: string, detail: string): PackOutcome<MidjourneyResult> {
  const gates: PackGate[] = [{ rule, severity: 'critical', detail, source: 'packs/midjourney/pipeline', target: 'midjourney' }];
  const advisories: string[] = [];
  const result: MidjourneyResult = { text: '', prompt: '', options: {}, authoring: 'prompt-text-only' };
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
  };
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

function toGates(gates: ReturnType<typeof auditMidjourney>): PackGate[] {
  return gates.map((gate) => ({ rule: gate.rule, severity: gate.severity, detail: gate.detail, source: gate.source ?? 'packs/midjourney/audit', target: gate.target }));
}

/** Handwritten flow: validate brief/dependency → run pack-owned writer → compile → audit. */
export async function runMidjourneyPipeline(input: PackInput, deps: PackDeps): Promise<PackOutcome<MidjourneyResult>> {
  const started = Date.now();
  const brief = input.input?.trim();
  if (!brief) return failure('input_required', 'A non-empty image description is required.');
  const optionsBag = input.options ?? {};
  const rawOptions = optionsBag.midjourney ?? optionsBag;
  const checkedOptions = validateMidjourneyOptions(rawOptions);
  if (checkedOptions.error) return failure('invalid_options', checkedOptions.error);
  const options = checkedOptions.options ?? {};
  if (deps.signal?.aborted) return failure('cancelled', 'Prompt authoring was cancelled before the writer ran.');
  if (!deps.runAgent) return failure('agent_runner_unavailable', 'Midjourney prompt writing requires the generic pack-role runner (PackDeps.runAgent); no prompt was fabricated.');

  let drafted: string;
  try {
    const taskText = buildWriterTask({ input: brief, data: {}, options: { ...options } as Readonly<Record<string, unknown>> });
    drafted = extractPrompt(await deps.runAgent('writer', taskText));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failure('writer_failed', `Midjourney writer failed: ${message.slice(0, 300)}`);
  }
  if (deps.signal?.aborted) return failure('cancelled', 'Prompt authoring was cancelled after the writer returned.');
  if (!drafted) return failure('writer_empty', 'The writer returned no prompt text.');

  let compiled: CompiledMidjourneyPrompt;
  try {
    compiled = compileMidjourney({ prompt: drafted, options });
  } catch (error) {
    return failure('invalid_options', error instanceof Error ? error.message : String(error));
  }
  const gates = toGates(auditMidjourney(compiled));
  const ok = gates.every((gate) => gate.severity !== 'critical');
  const ms = Date.now() - started;
  deps.trace?.('midjourney.author', ms);
  const advisories = [
    'Authored prompt text only; no Midjourney account, queue, or image-generation service was contacted.',
    'Check parameter value compatibility against the active Midjourney model/version before submission.',
  ];
  const result: MidjourneyResult = { ...compiled, authoring: 'prompt-text-only' };
  return {
    ok,
    result,
    authorRecord: {
      stage: toStageResult(ok, { ...result }, gates, advisories),
      topLevel: { authoring: 'prompt-text-only', quality: gates.length ? 'degraded' : 'passed' },
      repairRounds: 0,
      enrich: 0,
    },
    status: ok ? 'completed' : 'failed',
    gates,
    advisories,
    trace: [{ name: 'writer_compile_audit', ms }],
  };
}
