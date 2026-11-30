/**
 * 授权校验（设计稿 §13.4 执行点 1）——**加载期 fail-fast，不是静默过滤**。
 *
 * 为什么 fail-fast：静默过滤会让「我声明了但没生效」变成不可见故障。
 * DSH 自己在 `restrict()` 上选择了对未知名抛错，这里沿用同一取向。
 *
 * 校验对象是**声明**（一份 GrantDeclaration），
 * 核对依据是**运行时真实状态**（注册表里的工具名、工具的真实归属、已注册的 skill-A）。
 * 所以本模块不做路径猜测，而是问「这个工具到底是谁注册的」。
 */
import {
  GrantValidationError,
  MAX_SUMMARY_CHARS,
  type GrantDeclaration,
  type PackId,
  type RoleId,
  type ToolName,
  type ToolOwnership,
} from './types.js';

export interface ValidateGrantsInput {
  readonly pack: PackId;
  readonly role: RoleId;
  readonly declaration: GrantDeclaration;
  /** 插件实际注册的工具名集合（`ctx.tools` 里的真实名字）。 */
  readonly registeredTools: ReadonlySet<ToolName>;
  /**
   * 工具归属表：工具名 → {scope, owner}。
   * 记录插件注册每个工具时它属于 global / 哪个 pack / 哪个角色。
   */
  readonly toolOwners: ReadonlyMap<ToolName, ToolOwnership>;
  /** DSH 已注册的 skill-A（SKILL.md）name 集合。 */
  readonly knownDshSkills: ReadonlySet<string>;
  /**
   * pack-skill 文件解析器：给定相对 ref 返回可读路径；返回 undefined 表示不存在。
   * 由调用方注入——保持 kernel 无 IO 依赖，测试也不必碰文件系统。
   * 不提供则跳过文件存在性检查。
   */
  readonly resolveSkillFile?: (ref: string) => string | undefined;
  /** 已知 pack id 集合，用于检测 cross-pack 引用。不提供则只查路径逃逸。 */
  readonly knownPacks?: ReadonlySet<PackId>;
  /** Exact role directory names; underscore-prefixed infrastructure is never a role. */
  readonly knownRoles?: ReadonlySet<RoleId>;
  /** Effective parent tool grants. When supplied, role grants may only narrow this set. */
  readonly inheritedTools?: ReadonlySet<ToolName>;
}

/** 检查一个 pack-skill ref 是否引用了别的 pack 或逃出了 pack 根。 */
function isCrossPackRef(ref: string, pack: PackId, knownPacks?: ReadonlySet<PackId>): boolean {
  if (ref.includes('..')) return true;
  if (ref.startsWith('/') || ref.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(ref)) return true;
  if (knownPacks === undefined) return false;
  const segments = ref.split(/[\\/]+/);
  for (const seg of segments) {
    if (seg === pack) continue;
    if (knownPacks.has(seg)) return true;
  }
  return false;
}

/**
 * 校验一份声明。
 *
 * @throws {GrantValidationError} 任何一条不变量被违反时立即抛出。
 */
export function validateGrants(input: ValidateGrantsInput): void {
  const { pack, role, declaration, registeredTools, toolOwners, knownDshSkills } = input;
  const roleOwner = `${pack}/${role}`;

  for (const grant of declaration.tools ?? []) {
    if (grant.reason.trim() === '') {
      throw new GrantValidationError('missing_grant_reason', `工具 ${grant.tool} 的授权理由为空`);
    }
    if (!registeredTools.has(grant.tool)) {
      throw new GrantValidationError(
        'unknown_tool_grant',
        `工具 ${grant.tool} 不在注册表里；已注册：${[...registeredTools].sort().join(', ')}`,
      );
    }
    const owner = toolOwners.get(grant.tool);
    if (owner === undefined) {
      throw new GrantValidationError('unknown_tool_grant', `工具 ${grant.tool} 没有归属记录`);
    }
    if (grant.scope === 'role') {
      if (input.inheritedTools !== undefined && !input.inheritedTools.has(grant.tool)) {
        throw new GrantValidationError('role_tool_escalation', `角色 ${roleOwner} 引入了父层未授权工具 ${grant.tool}`);
      }
      // I2：角色专用工具必须注册在该角色自己名下
      if (owner.scope !== 'role' || owner.owner !== roleOwner) {
        throw new GrantValidationError(
          'role_tool_outside_role_dir',
          `工具 ${grant.tool} 以 role 作用域声明，但实际归属是 ${owner.scope}${owner.owner ? `/${owner.owner}` : ''}（应为 role/${roleOwner}）`,
        );
      }
      if (grant.declaredBy !== roleOwner) {
        throw new GrantValidationError(
          'role_tool_outside_role_dir',
          `工具 ${grant.tool} 的 declaredBy=${grant.declaredBy ?? '(未填)'} 与角色 ${roleOwner} 不符`,
        );
      }
    } else {
      // I1：共享作用域不得引用角色专用工具
      if (owner.scope === 'role') {
        throw new GrantValidationError(
          'shared_grant_inside_role_dir',
          `工具 ${grant.tool} 实际是角色专用（role/${owner.owner ?? '?'}），不能以 ${grant.scope} 作用域共享`,
        );
      }
      if (grant.scope === 'pack' && owner.scope === 'pack' && owner.owner !== pack) {
        throw new GrantValidationError(
          'shared_grant_inside_role_dir',
          `工具 ${grant.tool} 属于 pack ${owner.owner}，不能被 pack ${pack} 共享`,
        );
      }
    }
  }

  const seenSkillInject = new Map<string, 'always' | 'lazy' | undefined>();
  for (const grant of declaration.skills ?? []) {
    if (grant.reason.trim() === '') {
      throw new GrantValidationError('missing_grant_reason', `skill ${grant.ref} 的授权理由为空`);
    }
    if (grant.summary !== undefined && grant.summary.length > MAX_SUMMARY_CHARS) {
      throw new GrantValidationError(
        'summary_too_long',
        `skill ${grant.ref} 的 summary 长度 ${grant.summary.length} 超过上限 ${MAX_SUMMARY_CHARS}`,
      );
    }
    const prevInject = seenSkillInject.get(grant.ref);
    if (prevInject !== undefined || seenSkillInject.has(grant.ref)) {
      if (prevInject !== (grant.inject ?? undefined)) {
        throw new GrantValidationError(
          'conflicting_skill_inject',
          `skill ${grant.ref} 在同一层声明里出现两次且 inject 不一致（${String(prevInject)} vs ${String(grant.inject)}）`,
        );
      }
      throw new GrantValidationError('duplicate_skill_grant', `skill ${grant.ref} 在同一层声明里重复出现`);
    }
    seenSkillInject.set(grant.ref, grant.inject);

    if (grant.kind === 'dsh-skill') {
      if (!knownDshSkills.has(grant.ref)) {
        throw new GrantValidationError(
          'unknown_dsh_skill',
          `skill-A ${grant.ref} 未在 DSH 注册；已注册：${[...knownDshSkills].sort().join(', ')}`,
        );
      }
      continue;
    }

    if (isCrossPackRef(grant.ref, pack, input.knownPacks)) {
      throw new GrantValidationError(
        'cross_pack_reference',
        `skill ${grant.ref} 引用了 pack ${pack} 之外的路径`,
      );
    }
    // I2：角色专用 skill 必须落在该角色自己的目录段下
    if (grant.scope === 'role') {
      const segments = grant.ref.split(/[\\/]+/);
      const roleSegmentIndex = segments.indexOf(role);
      if (roleSegmentIndex < 0) {
        throw new GrantValidationError(
          'role_skill_outside_role_dir',
          `skill ${grant.ref} 以 role 作用域声明，但路径里没有角色段 ${role}`,
        );
      }
    }
    if (input.resolveSkillFile !== undefined) {
      const resolved = input.resolveSkillFile(grant.ref);
      if (resolved === undefined) {
        throw new GrantValidationError('missing_skill_file', `skill 文件不存在：${grant.ref}`);
      }
    }
  }
}
