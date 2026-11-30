/**
 * 授权执行点（设计稿 §13.5 的执行点 2 与 3）。
 *
 * ★ **强制点不对称，必须记住**：
 * - **tool** 是模型之外的能力授予 → `RoleToolGuard` 用 DSH 的单调 guard 强制，
 *   提示注入无法绕过。
 * - **skill** 是模型之内的指令注入 → 只能做到「不注入就看不见」，
 *   强度低于 tool。**文档里不许把 skill 隔离说成与 tool 等价。**
 */
import type { Context } from '@deepseek-ai/cordis';
import type { AgentRole } from '../pack/types.js';
import type { PackId, RoleGrants, RoleId, ToolName } from './types.js';

// ─────────────────────────────────────────────────────────────
// 执行点 2：角色 prompt 组装期（skill 注入）
// ─────────────────────────────────────────────────────────────

export interface BuildRolePromptInput {
  /** 该角色解析后的授权面。 */
  readonly grants: RoleGrants;
  /** 角色定义。 */
  readonly role: AgentRole;
  /** 已经按五槽位骨架拼好的任务文本（persona/data/rules/output_contract）。 */
  readonly taskText: string;
  /**
   * skill 全文表：ref → 正文。
   * 由 pack 提供（角色 skill 片段是 `.ts` 字符串常量，见设计稿 §14.3）。
   * **不在 grants.skills 里的 ref 根本不会被查这张表**——这是「看不见」的实现方式。
   */
  readonly skillContent: ReadonlyMap<string, string>;
}

export interface BuiltRolePrompt {
  /** system 段：角色 persona + 注入的 skill。 */
  readonly system: string;
  /** user 段：任务文本本体。 */
  readonly user: string;
  /** 实际注入的 skill ref（进 trace / observability）。 */
  readonly injectedSkills: readonly string[];
}

/**
 * 组装角色提示词。
 *
 * - `inject: 'always'` 的 skill 注入全文；
 * - `inject: 'lazy'` 的只注入一行摘要，并告诉角色「需要时说明要展开哪个」；
 * - 不在 grants 里的 skill 一律不读——**这是唯一在模型内有效的隔离手段**。
 */
export function buildRolePrompt(input: BuildRolePromptInput): BuiltRolePrompt {
  const { grants, role, taskText, skillContent } = input;

  const full: string[] = [];
  const lazy: string[] = [];
  const injectedSkills: string[] = [];

  for (const skill of grants.skills) {
    if (skill.inject === 'always') {
      const body = skillContent.get(skill.ref);
      if (body === undefined || body.trim() === '') continue;
      full.push(`<skill name="${skill.ref}">\n${body}\n</skill>`);
      injectedSkills.push(skill.ref);
    } else {
      const summary = skill.summary ?? skill.ref;
      lazy.push(`- ${skill.ref}: ${summary}`);
      injectedSkills.push(skill.ref);
    }
  }

  const systemParts: string[] = [role.persona.trim()];
  if (full.length > 0) {
    systemParts.push(
      ['<skills>', ...full, '</skills>'].join('\n'),
    );
  }
  if (lazy.length > 0) {
    systemParts.push(
      [
        '<available_skills>',
        ...lazy,
        '（以上技能当前只给了摘要。需要展开哪一个，就在你的输出里说明要展开的 skill 名称。）',
        '</available_skills>',
      ].join('\n'),
    );
  }

  return {
    system: systemParts.filter((p) => p !== '').join('\n\n'),
    user: taskText,
    injectedSkills,
  };
}

// ─────────────────────────────────────────────────────────────
// 执行点 3：运行时工具拒绝（模型之外的硬隔离）
// ─────────────────────────────────────────────────────────────

export interface RoleToolEntry {
  readonly pack: PackId;
  readonly role: RoleId;
  /** 该角色被授权的工具名集合。 */
  readonly allowed: ReadonlySet<ToolName>;
}

/**
 * 按角色收窄工具面。
 *
 * 用 DSH 的 `ctx.tools.guard()`：注册在普通 ctx 上的 guard **全局生效**，
 * 且 guard 是**单调的**（任何 listener 都不能把 deny 变回 allow），
 * 因此角色无法通过提示注入绕过。
 *
 * 角色身份从 `execution.agent.id` 取（agent 循环会填「代表谁调用」）。
 *
 * ★ **未登记的 agent 一律放行（fail-open）**：
 * 顶层合法调用也可能带 agent（评审子代理等），fail-closed 会误伤。
 * 代价是「登记之前」存在一个竞态窗口——见类注释里的登记时机要求。
 */
export class RoleToolGuard {
  private readonly byAgentId = new Map<string, RoleToolEntry>();
  private readonly disposeGuard: () => void;
  private disposed = false;

  /**
   * Names used by the pack AgentRole declarations. The host guard is global, so
   * only these explicit role identities (or role names registered dynamically)
   * are in Prompt Forge scope; unrelated agents and top-level calls stay alone.
   * `pm-` alone is not a scope marker: Prompt Forge also uses it for non-role
   * helpers such as critic/intent/text/tool agents.
   */
  private readonly roleNames = new Set([
    'pm-author', 'pm-enrich', 'pm-writer', 'pm-auditor', 'pm-repairer',
    'pm-script-analyst', 'pm-beat-director', 'pm-shot-writer',
    'pm-continuity-auditor', 'pm-shot-repairer',
  ]);

  constructor(ctx: Context) {
    const tools = (ctx as Context & { tools?: { guard?: unknown } }).tools;
    const guardFn = tools?.guard;
    if (typeof guardFn !== 'function') {
      throw new Error('role_tool_guard_unavailable: ctx.tools.guard is required to enforce Prompt Forge role grants');
    }
    this.disposeGuard = (guardFn as (fn: (execution: { agent?: { id?: unknown; name?: unknown }; name: string }) => string | undefined) => () => void).call(tools, (execution) => {
      const agent = execution.agent;
      // Untagged executions are top-level host calls, not role-agent calls.
      if (agent === undefined || agent === null) return undefined;
      const agentId = agent.id;
      const agentName = typeof agent.name === 'string' ? agent.name : undefined;
      const entry = agentId === undefined ? undefined : this.byAgentId.get(String(agentId));
      if (entry !== undefined) {
        if (entry.allowed.has(execution.name)) return undefined;
        return this.denial(entry, execution.name);
      }

      // An agent identity with no id/name cannot be safely attributed to a pack role.
      // Names let us recognize a Prompt Forge role whose activation id was not
      // registered (or is unknown); never use a broad `pm-*` prefix as scope.
      const roleName = agentName?.replace(/-\d+$/, '');
      if (roleName !== undefined && this.roleNames.has(roleName)) {
        return this.denial({
          pack: 'unknown',
          role: roleName.replace(/^pm-/, ''),
          allowed: new Set(),
        }, execution.name);
      }
      return undefined;
    });
  }

  private denial(entry: { readonly pack: string; readonly role: string; readonly allowed: ReadonlySet<ToolName> }, toolName: string): string {
    const usable = [...entry.allowed].sort().join(', ') || '(无)';
    return (
      `tool_not_granted：角色 ${entry.pack}/${entry.role} 未获授权使用 ${toolName}。` +
      `可用：${usable}。`
    );
  }

  /**
   * 登记「某个 agent id 属于哪个角色、能用哪些工具」。
   *
   * ★ 时序要求：必须在**该 agent 的第一次工具调用之前**完成登记。
   * 最自然的插入点是拿到 subagent activation 之后、await 其结果之前。
   */
  register(agentId: string, entry: RoleToolEntry): void {
    this.byAgentId.set(agentId, entry);
    // RoleId is the pack's stable identity; retain its canonical host name too
    // so an unregistered id cannot bypass grants for a role already in flight.
    this.roleNames.add(`pm-${entry.role}`);
  }

  unregister(agentId: string): void {
    this.byAgentId.delete(agentId);
  }

  /** 只有 constructor 成功挂载了 host guard 后才会实例化，因此恒为 true。 */
  get enforced(): boolean {
    return true;
  }

  /** 当前已登记的角色数（观测用）。 */
  get size(): number {
    return this.byAgentId.size;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.byAgentId.clear();
    this.disposeGuard();
  }
}

// ─────────────────────────────────────────────────────────────
// 执行点 2b：仅 skill 前言（工作流引擎用）
// ─────────────────────────────────────────────────────────────

/**
 * 只组装 skill 注入段，不含 persona。
 *
 * 为什么需要这个变体：编排器（pack 的 pipeline）已经把 persona 拼进 taskText 了，
 * 引擎再拼一次 persona 会造成重复注入。引擎只负责**它自己能负责的那一半**——
 * 把该角色的 skill 段放到 taskText 前面；persona 由 pack 的编排器负责。
 *
 * 这样两个执行点各自有明确归属，不会出现「都以为对方在注入」的空档，
 * 也不会出现同一段 persona 出现两次。
 */
export function buildSkillPreamble(
  grants: RoleGrants,
  skillContent: ReadonlyMap<string, string>,
): { preamble: string; injectedSkills: readonly string[] } {
  const full: string[] = [];
  const lazy: string[] = [];
  const injectedSkills: string[] = [];

  for (const skill of grants.skills) {
    if (skill.inject === 'always') {
      const body = skillContent.get(skill.ref);
      if (body === undefined || body.trim() === '') continue;
      full.push(`<skill name="${skill.ref}">\n${body}\n</skill>`);
      injectedSkills.push(skill.ref);
    } else {
      lazy.push(`- ${skill.ref}: ${skill.summary ?? skill.ref}`);
      injectedSkills.push(skill.ref);
    }
  }

  const parts: string[] = [];
  if (full.length > 0) parts.push(['<skills>', ...full, '</skills>'].join('\n'));
  if (lazy.length > 0) {
    parts.push(
      [
        '<available_skills>',
        ...lazy,
        '（以上技能当前只给了摘要。需要展开哪一个，就在你的输出里说明要展开的 skill 名称。）',
        '</available_skills>',
      ].join('\n'),
    );
  }
  return { preamble: parts.join('\n\n'), injectedSkills };
}
