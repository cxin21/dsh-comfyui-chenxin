/**
 * 授权层类型（设计稿 §13，来源 `docs/research/skills-tools-layering.md` §4.1）。
 *
 * 解决的问题：模型包（pack）落地后，「共享工具/skills」与「角色专用工具/skills」
 * 必须物理分目录（§14 不变式 I1/I2/I3），而运行时需要知道**某个角色到底拿到了什么**。
 * 这一层只负责「声明 → 解析 → 校验」，不负责执行，执行点在 enforce.ts。
 *
 * 设计要点（与 DSH 的关系）：
 * - DSH 的 `ctx.tools.guard()` 是单调的：任何 listener 都不能把 deny 变回 allow。
 *   本层的 deny 优先语义与之同构。
 * - DSH 的 skill 是**指令注入**（模型之内），工具是**能力授予**（模型之外）。
 *   两者的强制点不同，见设计稿 §13.5——文档里不许把 skill 隔离说成与 tool 等价。
 */

// ─────────────────────────────────────────────────────────────
// 作用域轴：与目录分层一一对应（设计稿 §14.2 的 I1/I2/I3）
// ─────────────────────────────────────────────────────────────

/**
 * 授权来源层。
 * - `global`：kernel 提供的基线默认可用性，任何 pack/role 都可以显式 deny 掉它。
 * - `pack`  ：pack 声明，该 pack 的角色继承。
 * - `role`  ：角色声明，仅该角色，且必须能解析到该角色自己目录下的注册。
 */
export type GrantScope = 'global' | 'pack' | 'role';

/**
 * pack id / role id / tool name。
 *
 * 【与调研稿的偏离，2026-11-25】调研稿 §4.1 用 branded type（`string & {__brand}`）区分三者。
 * 实现改用普通 string 别名，理由：
 * 1. pack id / role id 在几十处字面量出现，branded 会强制每处都走构造函数，纯增摩擦；
 * 2. 边界本来就由 `declaredBy === \`${pack}/${role}\`` 的运行时精确匹配守住，
 *    品牌类型带来的额外安全边际很小；
 * 3. 类型层面的区分换不来运行期行为的区分，而运行期匹配才是真正的闸门。
 * 类型仍按别名分开写，让读者一眼能看出这里混着三种 id。
 */
export type PackId = string;

/** 角色 id：一个 pack 内唯一。约定 kebab-case，与 DSH 的 SKILL_NAME 规则一致。 */
export type RoleId = string;

/** 工具名：与 `ctx.tools.register` 传入的名字逐字相同。 */
export type ToolName = string;

// ─────────────────────────────────────────────────────────────
// ToolGrant：能力授权（模型之外可强制）
// ─────────────────────────────────────────────────────────────

export interface ToolGrant {
  /** 工具名。必须在注册表里存在，否则加载期 fail-fast（`unknown_tool_grant`）。 */
  readonly tool: ToolName;
  /** 授权来源层。决定这个 grant 由谁声明、由谁可以撤销。 */
  readonly scope: GrantScope;
  /** 声明者。`global` 时省略；`pack` 时为 pack id；`role` 时为 `${packId}/${roleId}`。 */
  readonly declaredBy?: string;
  /**
   * 可选：把一个 pack 共享工具锁死在特定角色。省略 = 不限角色。
   */
  readonly onlyRoles?: readonly RoleId[];
  /** 人类可读的授权理由。必填——防止「抄一行 grant 不知道自己为什么需要」。 */
  readonly reason: string;
}

// ─────────────────────────────────────────────────────────────
// SkillGrant：指令授权（模型之内软隔离）
// ─────────────────────────────────────────────────────────────

export interface SkillGrant {
  /**
   * - `pack-skill`：pack 自有的 skill 片段（Markdown 字符串常量或文件）。
   * - `dsh-skill` ：DSH 注册的 SKILL.md（skill-A），用 name 引用。
   */
  readonly kind: 'pack-skill' | 'dsh-skill';
  /** `pack-skill` 时为相对 pack 根的路径；`dsh-skill` 时为 SKILL.md 的 name。 */
  readonly ref: string;
  readonly scope: GrantScope;
  readonly declaredBy?: string;
  readonly onlyRoles?: readonly RoleId[];
  /**
   * 注入方式：
   * - `always`：每次组装角色 prompt 都注入全文。
   * - `lazy`  ：只注入摘要行，角色需要时再显式要求展开。
   * 默认 `lazy`——理由是 token 成本（实测 3 个 camera-* SKILL.md ≈ 50KB ≈ 15K tokens）。
   */
  readonly inject?: 'always' | 'lazy';
  /** 摘要行，`inject='lazy'` 时进 prompt。上限 200 字符（`summary_too_long`）。 */
  readonly summary?: string;
  readonly reason: string;
}

// ─────────────────────────────────────────────────────────────
// 三层声明 + 解析结果
// ─────────────────────────────────────────────────────────────

/** 任一层的声明集合。 */
export interface GrantDeclaration {
  readonly tools?: readonly ToolGrant[];
  readonly skills?: readonly SkillGrant[];
  /**
   * 显式拒绝。优先级高于任何 allow（含 global）。
   * 这是唯一能让下层收窄上层的机制。
   */
  readonly denyTools?: readonly ToolName[];
  readonly denySkills?: readonly string[];
}

/** 解析后的、某个角色实际拥有的能力面。 */
export interface RoleGrants {
  readonly pack: PackId;
  readonly role: RoleId;
  readonly tools: ReadonlySet<ToolName>;
  readonly skills: readonly ResolvedSkill[];
  /** 解析过程的留痕，进 envelope 的 observability。 */
  readonly trace: readonly GrantTraceEntry[];
}

export interface ResolvedSkill {
  readonly kind: 'pack-skill' | 'dsh-skill';
  readonly ref: string;
  readonly inject: 'always' | 'lazy';
  readonly summary?: string;
  /** 解析出的绝对路径（pack-skill）或 DSH name（dsh-skill）。 */
  readonly resolved: string;
}

export interface GrantTraceEntry {
  readonly source: GrantScope;
  readonly action: 'allow' | 'deny';
  readonly name: string;
  readonly reason: string;
}

// ─────────────────────────────────────────────────────────────
// 校验用类型
// ─────────────────────────────────────────────────────────────

/** 工具的归属：插件实际注册时记录，校验时用来核对 grant 的 scope 与真实归属一致。 */
export interface ToolOwnership {
  readonly scope: GrantScope;
  /** `pack` scope 时为 pack id；`role` scope 时为 `${packId}/${roleId}`。 */
  readonly owner?: string;
}

/** 校验失败抛出的错误。`code` 是稳定的机器可读码，对齐设计稿 §13.3 的失败语义表。 */
export class GrantValidationError extends Error {
  readonly code: string;
  readonly detail: string;

  constructor(code: string, detail: string) {
    super(`grant_validation_failed:${code} — ${detail}`);
    this.name = 'GrantValidationError';
    this.code = code;
    this.detail = detail;
  }
}

/** `inject` 的缺省值。 */
export const DEFAULT_SKILL_INJECT = 'lazy' as const;

/** skill 摘要行的字符上限（设计稿 §13.4 token 预算）。 */
export const MAX_SUMMARY_CHARS = 200;
