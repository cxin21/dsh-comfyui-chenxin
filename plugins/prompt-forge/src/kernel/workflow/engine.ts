/**
 * LLM 工作流引擎（2026-11-22）——节点的执行纪律。
 *
 * 引擎只做四件事：
 *   1. 按节点策略解析执行器（2026-11-24 team-only：subagent-v2，节点名 pm-<role>）；
 *   2. 跑节点（角色调用或任意节点体）；
 *   3. 失败分类 + 有限重试（取消不重试）；
 *   4. 记逐节点 trace（id / role / executor / ok / ms / attempts / error）。
 *
 * 它**不**吞掉控制流：修复轮、审计门、预算台账仍由编排器决定。
 * 「流程的形状」是业务语义，引擎只管「每个角色怎么被执行」。
 */
import type { Context } from '@deepseek-ai/cordis';
import { resolveTransport, type TransportKind } from '../llm/transport.js';
import type { RoleGrants } from '../grants/types.js';
import { buildSkillPreamble, type RoleToolGuard } from '../grants/enforce.js';
import type {
  RoleRunner,
  WorkflowExecutor,
  WorkflowNodeError,
  WorkflowNodeOutcome,
  WorkflowNodeResult,
  WorkflowNodeSpec,
  WorkflowTrace,
} from './types.js';

export interface WorkflowEngineOptions {
  ctx: Context;
  /** direct 路径的模型路由（惰性解析） */
  resolveRoute?: () => { provider: string; model: string };
  /** 团队执行器需要的 parent Agent（live runtime instance） */
  parent?: unknown;
  signal?: AbortSignal;
  /** 缺省执行器策略；缺省 = auto（跟随 PM_TRANSPORT / 能力探测） */
  defaultExecutor?: WorkflowExecutor;
  /**
   * §13 执行点 3：角色工具面解析器。
   *
   * 由调用方（工具层）用当前 pack 的声明闭包出来：`role → RoleGrants`。
   * 引擎在子代理激活成功后把 `grants.tools` 登记进 `roleToolGuard`，
   * 从而让 `AgentRole.tools` 在**模型之外**真正生效（DSH guard 单调，无法被提示注入绕过）。
   * 返回 undefined = 该角色未声明授权面，不登记（guard 对未登记 agent fail-open）。
   */
  grantsFor?: (role: string) => RoleGrants | undefined;
  /** §13 执行点 3 的 guard 实例；缺省 = 不强制（未接线的宿主保持旧行为）。 */
  roleToolGuard?: RoleToolGuard;
  /**
   * §14 执行点 2b：按 ref 取 pack-skill 正文。
   *
   * 引擎把该角色被授权的 skill 段（`always` 全文 / `lazy` 摘要行）拼成 preamble，
   * **前置**到 taskText。persona 不在这里拼——那是 pack 编排器的职责，
   * 两处都拼会让同一段 persona 出现两次。
   *
   * 缺省 = 不注入（未接线的宿主保持旧行为）。
   */
  skillContentFor?: (pack: string, refs: readonly string[]) => ReadonlyMap<string, string>;
}

function classify(err: unknown, aborted: boolean): WorkflowNodeError {
  const message = err instanceof Error ? err.message : String(err);
  if (aborted || /cancel|abort/i.test(message)) {
    return { code: 'cancelled', message };
  }
  // §13 defines only transport_unavailable, llm_failed, and cancelled. Preserve
  // the explicit transport boundary; every other non-cancelled runner error,
  // including typed parse_failed/unknown errors, is llm_failed and follows maxAttempts.
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (code === 'transport_unavailable') return { code, message };
  }
  return { code: 'llm_failed', message };
}

/**
 * 2026-11-25（A/B 真实会话缺陷 #42）：team transport 偶发 `stopReason=error`（子代理未完成）
 * 会让 auditor/repairer 直接失守 → loop_exhausted → quality=fallback，把随机抖动误报成质量差。
 * llm_failed 缺省补 1 次重试（取消不重试）；显式 spec.maxAttempts 仍然优先（>= 该值时不再追加）。
 */
const DEFAULT_LLM_RETRIES = 1;

/**
 * teammate 可见名（2026-11-24：DSH 团队面板按名辨识角色节点）：
 * `pm-<role>` 归一化到 host 契约 [a-z0-9-]{2,32} 且不以 lead 开头。
 */
function teammateName(role: string): string {
  const base = role.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'role';
  return `pm-${base}`.slice(0, 32).replace(/-+$/, '');
}

/**
 * 2026-11-24（A/B 真实会话缺陷）：host 对同 parent 下重复 teammate 名拒绝
 * startActivation（`agent name "pm-writer" is already used by another subagent`），
 * 且唯一性按 parent agent 生命周期判定——跨工具调用持续，插件实例级的计数不够。
 * 模块级序号：同插件实例内所有调用不重名（首轮 `pm-<role>`，之后 `pm-<role>-2/-3…`）。
 * 会话重启 = 新 parent agent = 新命名空间，计数器随进程新起即可。
 */
const nameSeqByRole = new Map<string, number>();

/** 测试专用：清空模块级 teammate 名计数（其余代码禁止调用） */
export function resetTeammateNameSeqForTest(): void {
  nameSeqByRole.clear();
}

/**
 * #53（2026-11-26 真实出稿诊断）：单节点撞名自愈上限。
 * host 注册表按 parent 生命周期判定唯一性，历史子代理可能已占用 pm-<role>-2…pm-<role>-21+
 * （真实日志撞到 pm-shot-repairer-21），远超旧的固定 20 上限。保留有限护栏防病态循环，
 * 但放宽到 128；配合「按报错名跳号」通常 1–2 次即收敛。
 */
const MAX_NAME_RENAME_TRIES = 128;

export class WorkflowEngine {
  private readonly nodes: WorkflowNodeOutcome[] = [];

  constructor(private readonly opts: WorkflowEngineOptions) {}

  private reserveName(role: string): string {
    const n = (nameSeqByRole.get(role) ?? 0) + 1;
    nameSeqByRole.set(role, n);
    return n === 1 ? teammateName(role) : teammateName(`${role}-${n}`);
  }

  /** 逐节点 trace（只读） */
  get trace(): readonly WorkflowNodeOutcome[] {
    return this.nodes;
  }

  snapshot(): WorkflowTrace {
    const totalMs = this.nodes.reduce((sum, n) => sum + n.ms, 0);
    return { nodes: [...this.nodes], totalMs };
  }

  /**
   * 角色节点：taskText → assistant 文本。
   * 失败时**抛出**（编排器既有的错误处理语义不变），但 trace 一定留下。
   */
  async runRole(spec: WorkflowNodeSpec, taskText: string): Promise<string> {
    const result = await this.run(spec, async ({ runner }) => {
      if (!runner) throw new Error('角色节点没有可用执行器');
      return runner(taskText);
    });
    if (!result.ok) {
      const err = result.error ?? { code: 'unknown', message: '角色节点失败' };
      throw new Error(err.message);
    }
    return result.value as string;
  }

  /**
   * 通用节点体。节点体拿到的 runner 是按本节点策略解析出来的
   * （策略='auto' 时跟随引擎默认；指定 'direct'/'subagent'/'subagent-v2' 时优先该执行器）。
   */
  async run<T>(
    spec: WorkflowNodeSpec,
    fn: (ctx: { runner?: RoleRunner; executor: TransportKind | 'none' }) => Promise<T>,
  ): Promise<WorkflowNodeResult<T>> {
    const started = Date.now();
    // 重试预算：显式 maxAttempts 优先；未声明时 llm_failed 类错误额外给 DEFAULT_LLM_RETRIES 次机会
    const explicitRetries = spec.maxAttempts;
    const maxAttempts = Math.max(1, (explicitRetries ?? 0) + 1);
    const llmAttemptCeiling = explicitRetries === undefined ? 1 + DEFAULT_LLM_RETRIES : maxAttempts;
    let attempts = 0;
    let lastError: WorkflowNodeError | undefined;
    let executor: TransportKind | 'none' = 'none';
    // 本节点唯一 teammate 名（重试轮复用同名——注册失败时名字未占用，重试合法）
    let reservedName = this.reserveName(spec.role);
    // 自愈护栏：改名重试上限（计数器单调递增必然收敛，防病态循环）
    let renameTries = 0;

    while (attempts < Math.max(maxAttempts, llmAttemptCeiling)) {
      attempts += 1;
      const resolved = this.resolveRunner(spec, reservedName);
      executor = resolved?.executor ?? 'none';
      if (!resolved) {
        lastError = {
          code: 'transport_unavailable',
          message: `节点 ${spec.id}（角色 ${spec.role}）没有可用执行器：team（subagent-v2）transport 不可用——需 host ≥0.2.2-rc.5 提供 ctx.subagents.startActivation 且存在 live parent Agent（从 Agent 会话内调用 prompt_author）`,
        };
        break;
      }
      try {
        const value = await fn({ runner: resolved.runner, executor: resolved.executor });
        const outcome: WorkflowNodeOutcome = {
          id: spec.id,
          role: spec.role,
          executor: resolved.executor,
          ok: true,
          ms: Date.now() - started,
          attempts,
        };
        this.nodes.push(outcome);
        return { ok: true, value, outcome };
      } catch (err) {
        const aborted = this.opts.signal?.aborted === true;
        const message = err instanceof Error ? err.message : String(err);
        // 2026-11-24（A/B 真实会话缺陷）：teammate 名与 parent 生命周期内的历史子代理撞名
        // （插件重载会重置模块计数，但 host 注册表不会）。换下一个名字原样重试本次激活，
        // 不计入 attempts 预算；计数器单调递增，必然收敛。
        const nameCollision = !aborted && /is already used by another subagent/.test(message);
        if (nameCollision && renameTries < MAX_NAME_RENAME_TRIES) {
          renameTries += 1;
          // #53：从报错里解析出 host 已占用的名字序号（如 pm-shot-repairer-21 → 21），
          // 把模块计数直接跳到该序号之后，避免逐个 +1 时撞满 renameTries 上限。
          const usedName = message.match(/agent name\s+"([^"]+)"/)?.[1];
          if (usedName) {
            const n = Number(usedName.match(/-(\d+)$/)?.[1] ?? 1);
            const base = teammateName(spec.role);
            if (usedName === base || usedName.startsWith(`${base}-`)) {
              const current = nameSeqByRole.get(spec.role) ?? 0;
              if (n >= current) nameSeqByRole.set(spec.role, n);
            }
          }
          reservedName = this.reserveName(spec.role);
          attempts -= 1;
          continue;
        }
        lastError = classify(err, aborted);
        // §13：transport_unavailable / cancelled 不重试；runner 抛错归 llm_failed，才按 maxAttempts。
        if (aborted || lastError.code !== 'llm_failed' || attempts >= llmAttemptCeiling) break;
      }
    }

    const outcome: WorkflowNodeOutcome = {
      id: spec.id,
      role: spec.role,
      executor,
      ok: false,
      ms: Date.now() - started,
      attempts,
      ...(lastError ? { error: lastError } : {}),
    };
    this.nodes.push(outcome);
    return { ok: false, error: lastError, outcome };
  }

  /**
   * 某节点策略下是否至少有一条可用执行器。
   * 调用方用它保持既有的「runner 缺失 → 管线按 fail-open 降级」语义：
   * 不可用时返回 undefined runner，而不是在第一次调用时才炸。
   */
  hasExecutor(spec?: WorkflowNodeSpec): boolean {
    return this.resolveRunner(spec ?? { id: 'probe', role: 'probe' }) !== undefined;
  }

  /** Resolve the single role-grant snapshot shared by tool enforcement and skill injection. */
  private resolveRoleGrants(spec: WorkflowNodeSpec): RoleGrants | undefined {
    const grantsFor = this.opts.grantsFor;
    if (!grantsFor) {
      if (this.opts.roleToolGuard) {
        throw new Error(`role_grants_resolver_required: roleToolGuard cannot enforce grants for ${spec.role}`);
      }
      return undefined;
    }

    const grants = grantsFor(spec.role);
    if (!grants && this.opts.roleToolGuard) {
      throw new Error(`role_grant_missing: roleToolGuard cannot enforce undeclared role ${spec.role}`);
    }
    if (grants?.skills.length && !this.opts.skillContentFor) {
      throw new Error(`role_skill_content_resolver_required: role ${spec.role} declares skills but no skillContentFor resolver`);
    }
    return grants;
  }

  /** §13: register the role's tool surface with the hard runtime guard. */
  private registerRoleGuard(grants: RoleGrants | undefined): ((agentId: string) => void) | undefined {
    const guard = this.opts.roleToolGuard;
    if (!guard || !grants) return undefined;
    return (agentId: string) => {
      guard.register(agentId, {
        pack: grants.pack,
        role: grants.role,
        allowed: grants.tools,
      });
    };
  }

  /** §14 execution point 2b: inject the declared role-skill preamble. */
  private buildSkillPreambleFor(grants: RoleGrants | undefined): string {
    if (!grants || grants.skills.length === 0) return '';
    const skillContentFor = this.opts.skillContentFor;
    if (!skillContentFor) {
      throw new Error(`role_skill_content_resolver_required: role ${grants.role} declares skills but no skillContentFor resolver`);
    }
    const content = skillContentFor(
      grants.pack,
      grants.skills.map((s) => s.ref),
    );
    return buildSkillPreamble(grants, content).preamble;
  }

  private resolveRunner(spec: WorkflowNodeSpec, name?: string): { runner: RoleRunner; executor: TransportKind } | undefined {
    const prefer = spec.executor && spec.executor !== 'auto' ? spec.executor : this.opts.defaultExecutor;
    const grants = this.resolveRoleGrants(spec);
    const register = this.registerRoleGuard(grants);
    const preamble = this.buildSkillPreambleFor(grants);
    const guard = this.opts.roleToolGuard;
    const transport = resolveTransport(this.opts.ctx, {
      resolveRoute: this.opts.resolveRoute,
      parent: this.opts.parent,
      signal: this.opts.signal,
      labelPrefix: spec.labelPrefix,
      name: name ?? teammateName(spec.role),
      ...(register
        ? {
            onActivated: register,
            onDeactivated: (agentId: string) => guard?.unregister(agentId),
          }
        : {}),
      // team-only：prefer 只保留参数兼容，选择结果恒为 subagent-v2
      prefer: prefer && prefer !== 'auto' ? prefer : undefined,
    });
    if (!transport) return undefined;
    return {
      runner: (taskText: string) => transport.run(preamble === '' ? taskText : `${preamble}\n\n${taskText}`),
      executor: transport.kind,
    };
  }
}
