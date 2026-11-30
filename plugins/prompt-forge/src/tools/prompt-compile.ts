import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import { runStage } from '../kernel/stage/run-stage.js';
import { assembleEnvelope, computeNextAction } from '../kernel/envelope/index.js';
import { getPack } from '../plugin/registry.js';
import type { StageResult } from '../kernel/stage/types.js';
import { serializeReport } from '../kernel/audit/report.js';

export interface CompileArgs {
  target?: string;
  shots?: Record<string, unknown>;
  scenario_id?: string;
  form_fields?: Record<string, unknown>;
  stage?: string;
  output_lang?: string;
  audit_only?: boolean;
  preflight_only?: boolean;
  slots?: Record<string, unknown>;
  variant?: string;
}

/** Generic compatibility helper for callers that need a serialized compile envelope. */
export function compilePackEnvelope(target: string, args: CompileArgs): string {
  const pack = getPack(target);
  if (!pack || pack.status !== 'ready' || !pack.dialect) throw new Error(`DIALECT_NOT_AVAILABLE: ${target} pack 未就绪`);
  const formFields = { ...(args.form_fields ?? {}), ...(args.output_lang ? { output_lang: args.output_lang } : {}) };
  const input = {
    target: target as never,
    slots: args.slots,
    shots: args.shots,
    scenarioId: args.scenario_id,
    stage: args.stage,
    formFields,
    variant: args.variant,
    auditOnly: args.audit_only === true,
    judge: 'off' as const,
  };
  const stage = runStage(input, pack.dialect);
  const projected = pack.dialect.projectEnvelope?.(stage.result as never);
  return stageToEnvelope(stage, args.audit_only === true, projected);
}

function stageToEnvelope(stage: StageResult, omitResult = false, projected?: Readonly<Record<string, unknown>>): string {
  const env = JSON.parse(assembleEnvelope(stage, undefined, undefined, undefined, { next_action: computeNextAction(stage) })) as Record<string, unknown>;
  if (omitResult) delete env.result;
  else if (env.result === undefined) env.result = stage.result;
  const reserved = new Set(['ok', 'result', 'audit', 'advisories', 'next_action']);
  for (const [key, value] of Object.entries(projected ?? {})) if (!reserved.has(key)) env[key] = value;
  return serializeReport(env as never);
}

export function registerCompileTool(ctx?: Context) {
  type LogCtx = { logger?: { info?: (msg: string) => void } };
  const logInfo = (msg: string) => (ctx as unknown as LogCtx | undefined)?.logger?.info?.(msg);
  return defineTool({
    name: 'prompt_compile',
    description: '确定性编译+审计：按已就绪的目标方言包 normalize、compile、audit 与 budget；preflight_only 仅调用方言 constraints，不生成提示词正文。',
    parameters: {
      target: { type: 'string', default: 'h3', description: '已注册的模型 pack id' },
      slots: { type: 'object', description: '方言输入槽位', default: {}, additionalProperties: true },
      variant: { type: 'string', description: '方言变体' },
      shots: { type: 'object', description: '直接传入方言 shots 数据', default: {}, additionalProperties: true },
      scenario_id: { type: 'string', description: '场景 id；由目标方言解析' },
      form_fields: { type: 'object', description: '场景表单字段；由目标方言解析', default: {}, additionalProperties: true },
      stage: { type: 'string', description: '方言 stage；省略时由目标方言推断' },
      output_lang: { type: 'string', default: 'zh', description: '输出语言 zh/en/ja' },
      audit_only: { type: 'boolean', default: false, description: '只返回审计结果（不返回提示词正文）' },
      preflight_only: { type: 'boolean', default: false, description: '只执行目标方言 constraints，不编译' },
    },
    output: { schema: { type: 'string', description: 'Envelope JSON 字符串 {ok, result?, audit, advisories, next_action}' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args: CompileArgs, _exec: ToolRunContext) {
      const target = String(args.target || 'h3');
      const pack = getPack(target);
      if (!pack || pack.status !== 'ready' || !pack.dialect) throw new Error(`DIALECT_NOT_AVAILABLE: ${target} pack 未就绪`);
      logInfo(`[prompt-forge] prompt_compile target=${target}${args.scenario_id ? ` scenario=${String(args.scenario_id).trim()}` : ''}`);
      const input = {
        target: target as never,
        slots: args.slots,
        shots: args.shots,
        scenarioId: args.scenario_id,
        stage: args.stage,
        formFields: { ...(args.form_fields ?? {}), ...(args.output_lang ? { output_lang: args.output_lang } : {}) },
        variant: args.variant,
        auditOnly: args.audit_only === true,
      };
      if (args.preflight_only) {
        const normalized = pack.dialect.normalize({ ...input, auditOnly: true }, { scenarioId: args.scenario_id, formFields: input.formFields });
        if (normalized.error) throw new Error(normalized.error);
        const value = normalized.value as { duration_seconds?: number; shots?: unknown[] } | undefined;
        const constraints = pack.dialect.constraints;
        const gates = constraints && value?.shots ? constraints.validate({ stage: normalized.stage ?? '', shots: { duration_seconds: value.duration_seconds ?? 0, shots: value.shots }, refs: normalized.references }) : [];
        const stage: StageResult = { ok: gates.every((gate) => gate.severity !== 'critical'), result: {}, gates, advisories: [], assumptions: [], targetSlotHint: pack.dialect.targetSlotHint };
        logInfo(`[prompt-forge] prompt_compile preflight_only → ok=${stage.ok} gates=${gates.length}`);
        return stageToEnvelope(stage, true);
      }
      const stage = runStage({ ...input, judge: 'off' }, pack.dialect);
      logInfo(`[prompt-forge] prompt_compile → ok=${stage.ok} gates=${stage.gates.length} critical=${stage.gates.filter((gate) => gate.severity === 'critical').length}`);
      return stageToEnvelope(stage, args.audit_only === true, pack.dialect.projectEnvelope?.(stage.result as never));
    },
  });
}
