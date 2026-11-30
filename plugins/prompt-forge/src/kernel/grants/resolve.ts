/**
 * 授权解析（设计稿 §13.3）。**纯函数**：无 IO、无 host 依赖、可全 mock。
 *
 * 解析规则（顺序敏感，必须按此实现）：
 *  1. tools = ∅，skills = ∅，trace = []。
 *  2. 并入 `global.tools` 中 `scope === 'global'` 且通过 `onlyRoles` 过滤的项。
 *  3. 并入 `packDecl.tools` 中 `scope === 'pack'` 且通过 `onlyRoles` 过滤的项。
 *  4. 并入 `roleDecl.tools` 中 `scope === 'role'` 且 `declaredBy === \`${pack}/${role}\`` 的项。
 *  5. **依次**应用 `global.denyTools` → `packDecl.denyTools` → `roleDecl.denyTools`。
 *  6. skills 同 2–5，但按 `ref` 去重，同一 ref 多次声明时**最具体的作用域胜出**
 *     （role > pack > global），用于覆盖 `inject` / `summary`。
 *
 * 「global 能否被 deny」的裁决：**能**。
 * 理由：`prompt_author` 是全局工具，但角色绝不能调用它（自指回路）。
 * 若 global 不可 deny，就得为 prompt_author 造特例，而例外会扩散。
 * 规则因此是：global 提供默认可用性，任何层都可以显式 deny；deny 是唯一的向下收窄通道。
 */
import {
  DEFAULT_SKILL_INJECT,
  type GrantDeclaration,
  type GrantScope,
  type GrantTraceEntry,
  type PackId,
  type ResolvedSkill,
  type RoleGrants,
  type RoleId,
  type SkillGrant,
  type ToolGrant,
  type ToolName,
} from './types.js';

export interface ResolveRoleGrantsInput {
  readonly pack: PackId;
  readonly role: RoleId;
  /** L0：kernel 提供的基线默认可用性。 */
  readonly global: GrantDeclaration;
  /** L1：pack 级声明。 */
  readonly packDecl: GrantDeclaration;
  /** L2：角色级声明。 */
  readonly roleDecl: GrantDeclaration;
}

/** `onlyRoles` 未设 = 不限角色。 */
function passesOnlyRoles(grant: { readonly onlyRoles?: readonly RoleId[] }, role: RoleId): boolean {
  if (grant.onlyRoles === undefined) return true;
  return grant.onlyRoles.includes(role);
}

/**
 * deny 数组没有 reason 字段（`denyTools` 是裸名数组），
 * trace 里补一条固定文案，理由由调用方在声明旁注释。
 */
function denyReason(scope: GrantScope): string {
  return `denied by ${scope} declaration`;
}

/**
 * 解析某个角色最终的工具与 skill 集合。
 *
 * @throws 不抛错。声明里的非法项由 `validateGrants` 在加载期拦下；
 *          这里只做「按规则解析」，遇到不匹配的 scope / declaredBy 的项**静默忽略**
 *          （它们不属于本层），静默忽略是安全的：越权项在这里根本进不来集合。
 */
export function resolveRoleGrants(input: ResolveRoleGrantsInput): RoleGrants {
  const { pack, role, global, packDecl, roleDecl } = input;
  const roleOwner = `${pack}/${role}`;

  const tools = new Set<ToolName>();
  const skillMap = new Map<string, ResolvedSkill>();
  const trace: GrantTraceEntry[] = [];

  const allowTool = (grant: ToolGrant, source: GrantScope): void => {
    if (!passesOnlyRoles(grant, role)) return;
    tools.add(grant.tool);
    trace.push({ source, action: 'allow', name: grant.tool, reason: grant.reason });
  };

  // 步骤 2：global 层
  for (const g of global.tools ?? []) {
    if (g.scope !== 'global') continue;
    allowTool(g, 'global');
  }
  // 步骤 3：pack 层
  for (const g of packDecl.tools ?? []) {
    if (g.scope !== 'pack') continue;
    allowTool(g, 'pack');
  }
  // 步骤 4：role 层——只有 declaredBy 精确匹配本角色才收（横向越权在此被堵死）
  for (const g of roleDecl.tools ?? []) {
    if (g.scope !== 'role') continue;
    if (g.declaredBy !== roleOwner) continue;
    allowTool(g, 'role');
  }

  // 步骤 5：依次应用三层 deny（单调——没有任何声明能把 deny 变回 allow）
  for (const [scope, decl] of [
    ['global', global],
    ['pack', packDecl],
    ['role', roleDecl],
  ] as const) {
    for (const name of decl.denyTools ?? []) {
      if (!tools.has(name)) continue;
      tools.delete(name);
      trace.push({ source: scope, action: 'deny', name, reason: denyReason(scope) });
    }
  }

  // 步骤 6：skills 与 tools 同构，但按 ref 去重，后写入的（更具体的作用域）覆盖先写入的
  const allowSkill = (grant: SkillGrant, source: GrantScope): void => {
    if (!passesOnlyRoles(grant, role)) return;
    const inject = grant.inject ?? DEFAULT_SKILL_INJECT;
    const resolved = grant.kind === 'dsh-skill' ? grant.ref : grant.ref;
    skillMap.set(grant.ref, {
      kind: grant.kind,
      ref: grant.ref,
      inject,
      ...(grant.summary !== undefined ? { summary: grant.summary } : {}),
      resolved,
    });
    trace.push({ source, action: 'allow', name: grant.ref, reason: grant.reason });
  };

  for (const g of global.skills ?? []) {
    if (g.scope !== 'global') continue;
    allowSkill(g, 'global');
  }
  for (const g of packDecl.skills ?? []) {
    if (g.scope !== 'pack') continue;
    allowSkill(g, 'pack');
  }
  for (const g of roleDecl.skills ?? []) {
    if (g.scope !== 'role') continue;
    if (g.declaredBy !== roleOwner) continue;
    allowSkill(g, 'role');
  }

  for (const [scope, decl] of [
    ['global', global],
    ['pack', packDecl],
    ['role', roleDecl],
  ] as const) {
    for (const ref of decl.denySkills ?? []) {
      if (!skillMap.has(ref)) continue;
      skillMap.delete(ref);
      trace.push({ source: scope, action: 'deny', name: ref, reason: denyReason(scope) });
    }
  }

  return {
    pack,
    role,
    tools,
    skills: [...skillMap.values()],
    trace,
  };
}
