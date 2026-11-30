/**
 * LLM transport（2026-11-22）——把「一次 one-shot LLM 调用」从 host seam 里抽出来，做成插件自己的抽象。
 *
 * ## 为什么要有这一层（第一性原理）
 * 插件此前把**整条** LLM 编排能力押在 `ctx.subagents.start` 这一个 host seam 上：
 * intent 拆解、批判评审、成文/审计/修复、H3 五槽位导演，全部走「一次性 spawn 子代理」。
 * host 0.2.2-rc.5 把这个 seam 改名改形了（`start` → `startActivation(spec)`，且 spec 要求
 * `parent: Agent` 真实运行时实例、参数形状完全不同），插件在 apply 期硬接线它 →
 * 直接抛错 → fiber rejected → **14 个 prompt-forge 工具全灭**（预设显示正常、其它插件正常，
 * 只有 prompt-forge 静默失能）。
 *
 * 正确的修法不是给每个调用点打补丁，而是把「调用 LLM」这件事从 seam 中抽出来：
 *   - core（intent/critic 的 persona/taskText/parse）——与 transport 无关的纯逻辑；
 *   - transport ——「把一段 taskText 变成一段 assistant 文本」的两个实现。
 * 两条 transport 拿到**同一份 taskText**，行为等价由结构保证。
 *
 * ## 实现面
 * - **subagent-v2（team，唯一路径）**：`ctx.subagents.startActivation(spec)`（host 0.2.2-rc.5 新 seam）——
 *   每个角色节点 = 一个有名有姓的 teammate，带自己的输出契约与模型路由；这是「团队形态」。
 * - direct（ctx.llm.stream 直连）与 subagent（旧 seam 一次性 spawn）的工厂函数保留导出，
 *   但**不进入 resolveTransport 的选择链**——2026-11-24 用户裁定：LLM 调用只保留 team 方式，
 *   不得静默改道直连。
 *
 * ## 开关
 * `PM_TRANSPORT` 环境变量已不再改变选择结果（唯一路径 = team）；保留读取兼容但无效果。
 */
import type { Context } from '@deepseek-ai/cordis';
import { completeTaskText } from '../../llm/complete.js';
import { createSubagentTextRunner } from './subagent-text.js';
import { createSubagentV2Runner, hasSubagentV2Seam } from './subagent-v2.js';

export type TransportKind = 'direct' | 'subagent' | 'subagent-v2';

export interface TransportOptions {
  /**
   * direct 路径的模型路由解析器（**惰性**——只在真的要发 LLM 请求时才解析，
   * 避免在不需要 LLM 的分支上提前抛「无法解析模型路由」）。
   */
  resolveRoute?: () => { provider: string; model: string };
  /** subagent 路径的 parent Agent（direct 路径忽略） */
  parent?: unknown;
  /** subagent 路径的 child label 前缀 */
  labelPrefix?: string;
  /**
   * teammate 可见名（subagent-v2）：DSH 团队面板按此名辨识角色节点（如 pm-writer）。
   * 契约 [a-z0-9-]{2,32} 且不以 lead 开头——由工作流引擎统一归一化后传入。
   */
  name?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /**
   * 节点级执行器偏好（工作流引擎用）：被偏好的执行器排到候选序列最前。
   * 未指定时按 PM_TRANSPORT / 能力探测排序。
   */
  prefer?: TransportKind;
  /**
   * §13：子代理激活/结束回调（只有 team 路径有子 agent id）。
   * 工作流引擎用它把角色工具面登记进 `RoleToolGuard`。
   */
  onActivated?: (agentId: string) => void;
  onDeactivated?: (agentId: string) => void;
}

export interface LlmTransport {
  readonly kind: TransportKind;
  /** 一次 one-shot 结构化产出：taskText → assistant 文本 */
  run(taskText: string): Promise<string>;
}

/** host 是否提供 subagents.start（旧 seam）；探测抛错（#40 守卫代理）视为不可用 */
export function hasSubagentSeam(ctx: unknown): boolean {
  try {
    return typeof (ctx as { subagents?: { start?: unknown } | undefined })?.subagents?.start === 'function';
  } catch {
    return false;
  }
}

/** host 是否提供 ctx.llm.stream（direct 路径依赖）；探测抛错视为不可用 */
export function hasLlmSeam(ctx: unknown): boolean {
  try {
    return typeof (ctx as { llm?: { stream?: unknown } | undefined })?.llm?.stream === 'function';
  } catch {
    return false;
  }
}

/**
 * direct transport：ctx.llm.stream 直连，taskText 逐字作为唯一一条 user 消息送出。
 * 与 subagent transport 的 prompt 形状一致（见 completeTaskText 注释）。
 */
export function createDirectTransport(ctx: Context, opts: TransportOptions = {}): LlmTransport | undefined {
  if (!hasLlmSeam(ctx)) return undefined;
  return {
    kind: 'direct',
    async run(taskText: string): Promise<string> {
      const route = opts.resolveRoute?.();
      if (!route) {
        throw new Error(
          'direct transport 无法解析模型路由：请先在当前会话选择 provider/model（Settings→Models）。插件不内置默认模型，完全跟随会话路由。',
        );
      }
      const { text } = await completeTaskText(ctx, {
        provider: route.provider,
        model: route.model,
        taskText,
        signal: opts.signal ?? new AbortController().signal,
      });
      if (!text.trim()) throw new Error('direct transport 未产出 assistant 文本');
      return text;
    },
  };
}

/**
 * subagent transport：包装既有的 createSubagentTextRunner（one-shot spawn，架构级禁工具）。
 * 保留旧行为，供 PM_TRANSPORT=subagent 回退与老 host 使用。
 */
export function createSubagentTransport(ctx: Context, opts: TransportOptions = {}): LlmTransport | undefined {
  if (!hasSubagentSeam(ctx)) return undefined;
  const parent = opts.parent ?? (ctx as { agent?: unknown } | undefined)?.agent;
  if (!parent) return undefined;
  const runner = createSubagentTextRunner(ctx as never, {
    labelPrefix: opts.labelPrefix,
    parent,
    signal: opts.signal,
    timeoutMs: opts.timeoutMs,
  });
  return {
    kind: 'subagent',
    run: (taskText: string) => runner(taskText),
  };
}

/**
 * subagent-v2 transport：host 0.2.2-rc.5 的新 seam（`ctx.subagents.startActivation`）。
 * 每个角色节点 = 一个有名有姓的 teammate（团队形态）：自己的角色 prompt、
 * 自己的输出契约（outputSchema）、自己的模型路由（agentOptions），
 * 结果按 delivery:'caller' 回给插件。
 *
 * 注意：新 seam 的 spec 里**没有工具白名单**（旧 seam 的 toolFilter），
 * 子代理可用工具由它自己的 composition 决定——需要 catalog 证据时改为
 * 在 prompt 里注入确定性检索结果。
 */
export function createSubagentV2Transport(ctx: Context, opts: TransportOptions = {}): LlmTransport | undefined {
  if (!hasSubagentV2Seam(ctx)) return undefined;
  const runner = createSubagentV2Runner(ctx as never, {
    parent: opts.parent,
    signal: opts.signal,
    labelPrefix: opts.labelPrefix,
    ...(opts.name ? { name: opts.name } : {}),
    timeoutMs: opts.timeoutMs,
    ...(opts.onActivated ? { onActivated: opts.onActivated } : {}),
    ...(opts.onDeactivated ? { onDeactivated: opts.onDeactivated } : {}),
  });
  if (!runner) return undefined;
  return {
    kind: 'subagent-v2',
    run: (taskText: string) => runner(taskText),
  };
}

/**
 * 选 transport——唯一路径 = team（subagent-v2）。
 * 2026-11-24 用户裁定：LLM 调用只保留 team 方式，去掉 direct / 旧 subagent 回退链。
 * 返回 undefined = team seam 不可用（调用方必须显式暴露：transport_unavailable 错误或
 * transport_team_unavailable advisory，绝不静默改道直连出稿）。
 * 节点级 prefer / PM_TRANSPORT 不再改变选择结果（保留参数兼容调用方）。
 */
export function resolveTransport(ctx: Context, opts: TransportOptions = {}): LlmTransport | undefined {
  void opts.prefer;
  return createSubagentV2Transport(ctx, opts);
}

/**
 * runner 形态便捷封装：返回 `(taskText) => Promise<string>` 或 undefined。
 * 与既有 createSubagentTextRunner / createSubagentToolRunner 的签名同型，
 * 所以 compositing/directing 编排器的 deps 不用改。
 */
export function createTransportRunner(
  ctx: Context,
  opts: TransportOptions = {},
): ((taskText: string) => Promise<string>) | undefined {
  const transport = resolveTransport(ctx, opts);
  if (!transport) return undefined;
  return (taskText: string) => transport.run(taskText);
}
