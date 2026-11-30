import { defineTool } from '@deepseek-ai/dsh-tools';
import { serializeReport } from '../kernel/audit/report.js';
import { getPack } from '../plugin/registry.js';
import type { AuditGate } from '../kernel/types.js';
import type { Config } from '../plugin/config.js';
import type { Context } from '@deepseek-ai/cordis';

export interface AuditContent {
  target: string;
  positive?: string;
  negative?: string;
  variant?: string;
  slots?: unknown;
  text?: string;
  stage?: string;
  duration?: number;
  shotCount?: number;
  references?: unknown[];
  compiled?: unknown;
}

export async function reconcileSemanticFallback(gates: AuditGate[], target = 'anima'): Promise<AuditGate[]> {
  const out: AuditGate[] = [];
  const pack = getPack(target);
  const catalog = pack?.status === 'ready' ? pack.knowledge?.catalog : undefined;
  for (const gate of gates) {
    if (gate.rule !== 'catalog_miss' || !catalog) { out.push(gate); continue; }
    const match = /^catalog_miss:(.+?)（/.exec(gate.detail);
    const query = match?.[1]?.trim();
    if (!query) { out.push(gate); continue; }
    try {
      const { hits } = await catalog.searchWithMeta(query, { mode: 'auto', limit: 5 });
      const top = hits[0];
      out.push(top?.prompt_form ? {
        rule: 'semantic_fallback', target, severity: 'minor',
        detail: `semantic_fallback:${query}→${top.prompt_form}（保留原文未替换）`, source: 'tools/prompt-audit',
      } : gate);
    } catch { out.push(gate); }
  }
  return out;
}

interface AuditPrepared { compiled: unknown; ctx: { stage?: string; references?: unknown[]; shots?: unknown; variant?: string } }
function prepareAudit(content: AuditContent): AuditPrepared {
  const hasImageFields = content.positive !== undefined || content.negative !== undefined;
  const compiled = content.compiled ?? (hasImageFields
    ? { positive: content.positive, negative: content.negative }
    : { text: content.text ?? '', text_zh: '' });
  const shots = content.slots ?? (content.duration !== undefined || content.shotCount !== undefined
    ? { duration_seconds: content.duration ?? 0, shots: Array.from({ length: Math.max(0, Math.floor(content.shotCount ?? 0)) }, () => ({ what: (content.text ?? '').slice(0, 200) })) }
    : undefined);
  return { compiled, ctx: { ...(content.stage !== undefined ? { stage: content.stage } : {}), ...(content.references ? { references: content.references } : {}), ...(content.variant ? { variant: content.variant } : {}), ...(shots !== undefined ? { shots } : {}) } };
}

export function auditContentEnvelope(content: AuditContent): string {
  const pack = getPack(content.target);
  if (!pack || pack.status !== 'ready' || !pack.dialect) throw new Error(`DIALECT_NOT_AVAILABLE: ${content.target} pack 未就绪`);
  const { compiled, ctx } = prepareAudit(content);
  let gates: AuditGate[];
  try {
    gates = pack.dialect.audit(compiled as never, ctx as never).gates.map((gate) => gate.rule === 'field_order'
      ? { ...gate, detail: `${gate.detail}；可使用 prompt_author 按目标方言生成后再审计` }
      : gate);
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    gates = [{ rule: 'field_order', target: content.target, severity: 'critical', detail: `${message}；请检查输入是否符合目标方言格式；可使用 prompt_author 按目标方言生成后再审计`, source: 'tools/prompt-audit' }];
  }
  const budget = pack.dialect.budget?.(compiled as never, ctx as never);
  const ok = gates.every((gate) => gate.severity !== 'critical');
  return serializeReport({ ok, audit: { passed: ok, gates, ...(budget !== undefined ? { budget } : {}) }, advisories: [] } as never);
}

export function registerAuditTool(ctx: Context, _config: Config) {
  type LogCtx = { logger?: { info?: (msg: string) => void } };
  const logInfo = (msg: string) => (ctx as unknown as LogCtx | undefined)?.logger?.info?.(msg);
  return defineTool({
    name: 'prompt_audit',
    description: '纯审计闸门（无 LLM）：按已就绪目标 pack 的 dialect.audit/budget 审计既有内容；传入通用文本、编译产物或方言上下文。',
    parameters: {
      target: { type: 'string', default: 'h3', description: '已注册的目标 pack id' },
      positive: { type: 'string', description: '可选正向文本' },
      negative: { type: 'string', description: '可选负向文本' },
      variant: { type: 'string', description: '方言变体' },
      slots: { type: 'object', description: '方言上下文/槽位', additionalProperties: true },
      text: { type: 'string', description: '已有提示词文本' },
      stage: { type: 'string', description: '方言 stage' },
      duration: { type: 'number', description: '时长秒数' },
      shotCount: { type: 'number', description: '镜头数' },
      references: { type: 'array', description: '引用素材' },
    },
    output: { schema: { type: 'string', description: 'Envelope JSON 字符串 {ok, audit, advisories}' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args: Record<string, unknown>) {
      const target = String(args.target ?? 'h3');
      const content: AuditContent = {
        target,
        positive: typeof args.positive === 'string' ? args.positive : undefined,
        negative: typeof args.negative === 'string' ? args.negative : undefined,
        variant: typeof args.variant === 'string' ? args.variant : undefined,
        slots: args.slots,
        text: typeof args.text === 'string' ? args.text : undefined,
        stage: typeof args.stage === 'string' ? args.stage : undefined,
        duration: typeof args.duration === 'number' ? args.duration : undefined,
        shotCount: typeof args.shotCount === 'number' ? args.shotCount : undefined,
        references: Array.isArray(args.references) ? args.references : undefined,
      };
      logInfo(`[prompt-forge] prompt_audit target=${target}${content.stage ? ` stage=${content.stage}` : ''}`);
      let out = auditContentEnvelope(content);
      try {
        const env = JSON.parse(out) as { audit?: { gates?: AuditGate[] } };
        const gates = env.audit?.gates ?? [];
        if (gates.some((gate) => gate.rule === 'catalog_miss')) {
          const reconciled = await reconcileSemanticFallback(gates, target);
          const ok = reconciled.every((gate) => gate.severity !== 'critical');
          out = serializeReport({ ok, audit: { passed: ok, gates: reconciled }, advisories: [] } as never);
        }
      } catch { /* enhancement failures preserve deterministic audit result */ }
      return out;
    },
  });
}
