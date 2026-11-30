/**
 * 从 pack 声明派生授权层输入（§13）。
 *
 * 归属：pack 的 `AgentTeam` 里已经写了每个角色的 `tools` / `skills`；
 * 这一层只把它们**按作用域重新归类**成 `resolveRoleGrants` 要的三层输入，
 * 不做任何模型判断（kernel 不认识任何模型名）。
 *
 * 归类规则（与 §13.2 的三层语义一致）：
 * - `scope: 'pack'`  的 grant 进 pack 层（该 pack 的全部角色继承；用 `onlyRoles` 收窄）；
 * - `scope: 'role'`  的 grant 进角色层（只有 `declaredBy === pack/role` 的角色收）；
 * - `scope: 'global'` 的 grant 进 global 层（kernel 基线，任何 pack 可 deny）。
 */
import type { AgentTeam, ModelPack } from './types.js';
import type { GrantDeclaration, ToolGrant, SkillGrant, RoleGrants } from '../grants/types.js';
import { resolveRoleGrants } from '../grants/resolve.js';

/**
 * 把一批 grant 按 scope 分桶，**工具与 skill 分开**。
 *
 * 分开不是洁癖：`ToolGrant` 的标识是 `.tool`，`SkillGrant` 的标识是 `.ref`。
 * 混在一个数组里会让下游按 `.ref` 读工具授权 → `ref === undefined` →
 * 在 `isCrossPackRef` 里炸成 `Cannot read properties of undefined (reading 'includes')`
 * （2026-11-27 实测踩过，assemble 启动校验第一次跑就红）。
 */
function bucket(grants: readonly (ToolGrant | SkillGrant)[]): {
  tools: { global: ToolGrant[]; pack: ToolGrant[]; role: ToolGrant[] };
  skills: { global: SkillGrant[]; pack: SkillGrant[]; role: SkillGrant[] };
} {
  const out = {
    tools: { global: [] as ToolGrant[], pack: [] as ToolGrant[], role: [] as ToolGrant[] },
    skills: { global: [] as SkillGrant[], pack: [] as SkillGrant[], role: [] as SkillGrant[] },
  };
  for (const g of grants) {
    if ('tool' in g) out.tools[g.scope].push(g);
    else out.skills[g.scope].push(g);
  }
  return out;
}

/**
 * 把一个 pack 的全部角色声明摊平成一份声明（用于 global/pack 层）。
 *
 * **必须按标识去重**：pack 作用域的授权本来就是「多角色共用的那一份」，
 * 两个角色各声明一次同一个 pack-skill（h3 的 script-analyst 与 beat-director 都挂
 * anchor skill）是**正常写法**，摊平后不该变成「重复声明」错误。
 * 去重键：工具用 `.tool`，skill 用 `.ref`；保留首次出现的那个（同层同 ref 的 inject
 * 冲突由 `validateGrants` 在去重前无法察觉——所以这里遇到 inject 不一致时保留先者，
 * 由角色层校验各自那份来兜底）。
 */
export function packDeclaration(pack: ModelPack): GrantDeclaration {
  const all = Object.values(pack.agents.roles).flatMap((r) => [...(r.tools ?? []), ...(r.skills ?? [])]);
  const b = bucket(all);
  const dedupeTools = (list: readonly ToolGrant[]): ToolGrant[] => {
    const seen = new Set<string>();
    return list.filter((g) => (seen.has(g.tool) ? false : (seen.add(g.tool), true)));
  };
  const dedupeSkills = (list: readonly SkillGrant[]): SkillGrant[] => {
    const seen = new Set<string>();
    return list.filter((g) => (seen.has(g.ref) ? false : (seen.add(g.ref), true)));
  };
  return {
    tools: dedupeTools([...b.tools.global, ...b.tools.pack]),
    skills: dedupeSkills([...b.skills.global, ...b.skills.pack]),
  };
}

/** 某角色自己的角色层声明（只收 scope='role'）。 */
export function roleDeclaration(agents: AgentTeam, role: string): GrantDeclaration {
  const r = agents.roles[role];
  if (!r) return {};
  const b = bucket([...(r.tools ?? []), ...(r.skills ?? [])]);
  return { tools: b.tools.role, skills: b.skills.role };
}

/**
 * 解析某角色最终的工具/skill 面。
 *
 * `globalDecl` 由调用方给（kernel 基线，缺省空——「默认什么都没有」比「默认全有」安全）。
 */
export function resolvePackRoleGrants(
  pack: ModelPack,
  role: string,
  globalDecl: GrantDeclaration = {},
): RoleGrants | undefined {
  // Unknown roles are not an empty authorization surface. Returning undefined
  // preserves the workflow engine's compatibility contract: the guard only
  // registers agents for declared roles; an accidental/legacy node name stays
  // fail-open instead of silently denying every tool.
  if (!pack.agents.roles[role]) return undefined;
  return resolveRoleGrants({
    pack: pack.id,
    role,
    global: globalDecl,
    packDecl: packDeclaration(pack),
    roleDecl: roleDeclaration(pack.agents, role),
  });
}
