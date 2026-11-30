/**
 * direct Intent Provider（2026-11-22）——把 intent core 的 taskText 经 **direct transport**
 * （ctx.llm.stream 直连）送出。
 *
 * 与 createSubagentIntentProvider 的关系：**同一个 core（persona/schema/taskText/parse），
 * 两个 transport**。因此：
 *   - persona/schema 解析口径一致（semantic > blueprint > legacy）；
 *   - compositingMode 分支在两条路上都存在（此前只有 subagent 侧有 → 直连会静默降级成 legacy slots）；
 *   - 输出解析/归一化/澄清投影完全一致。
 *
 * 路由（provider/model）从调用方 exec 惰性解析——插件不内置默认模型，完全跟随会话路由。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { PackIntentDraft, PackIntentRequest } from '../pack/types.js';
import { resolveRoute, type ExecLike } from '../../llm/route.js';
import { resolveTransport } from './transport.js';
import { getWorkflowEngine } from '../workflow/registry.js';
import { getIntentSpec } from './intent-registry.js';
import {
  applyBlueprintClarify,
  buildIntentTaskText,
  extractJsonCandidate,
  parseIntentDraft,
  resolveIntentPersonaSchema,
  type IntentPromptOptions,
} from './intent-core.js';

export interface DirectIntentProviderOptions extends IntentPromptOptions {
  /** Optional invocation-scoped role dispatch. Keeps concurrent tool calls isolated from ctx registries. */
  runRole?: (roleId: string, taskText: string) => Promise<string>;
  /** Existing parser test seam. */
  _testOverride?: (rawText: string, req: PackIntentRequest) => PackIntentDraft | null;
}

/**
 * 创建 direct Intent Provider：ownerCtx 在此一次性绑定，返回可装入 author.ts seam 的 AuthorIntentFn。
 */
export function createDirectIntentProvider(
  ctx: Context,
  opts: DirectIntentProviderOptions = {},
): (req: PackIntentRequest, exec?: ExecLike) => Promise<PackIntentDraft> {
  return async function directIntent(req: PackIntentRequest, exec?: ExecLike): Promise<PackIntentDraft> {
    const live = exec as ExecLike | undefined;
    if (!live) {
      throw new Error(
        'direct Intent Provider 需要调用上下文（exec）：请从 Agent 会话内调用 prompt_author（路由完全跟随会话）。',
      );
    }
    // B7（外部基准 2026-09）：catalog 候选召回注入——检索证据进生成回路
    const candidates = (Array.isArray(req.catalogCandidates) ? req.catalogCandidates : []).filter(
      (c) => typeof c === 'string' && c.trim(),
    );
    const resolved = resolveIntentPersonaSchema(req, opts);
    const taskText = buildIntentTaskText(req, resolved, candidates);
    // 2026-11-22（工作流层）：若本次调用已注册工作流引擎，intent 节点走引擎 →
    // trace 里留下「角色=intent、执行器、耗时、失败分类」，并与其它角色共享执行器策略。
    const engine = getWorkflowEngine(ctx);
    let text: string;
    const executionRoleId = getIntentSpec(req.target)?.executionRoleId;
    if (!executionRoleId) {
      throw new Error(`intent_execution_role_unavailable:${req.target}`);
    }
    if (opts.runRole) {
      text = await opts.runRole(executionRoleId, taskText);
    } else if (engine) {
      text = await engine.runRole(
        { id: executionRoleId, role: executionRoleId, labelPrefix: `pm-${executionRoleId}` },
        taskText,
      );
    } else {
      const transport = resolveTransport(ctx, {
        resolveRoute: () => resolveRoute(live),
        parent: live.agent ?? (ctx as { agent?: unknown } | undefined)?.agent,
        labelPrefix: `pm-${executionRoleId}`,
        signal: live.signal,
      });
      if (!transport) {
        throw new Error(
          'Intent Provider 不可用：ctx.llm.stream 与 ctx.subagents.start 均不可用（host 未加载 LLM 服务或 subagent 服务）。',
        );
      }
      text = await transport.run(taskText);
    }
    if (opts._testOverride) {
      const o = opts._testOverride(text, req);
      if (o) return applyBlueprintClarify(o, req);
    }
    return applyBlueprintClarify(parseIntentDraft(extractJsonCandidate(text), req), req);
  };
}
