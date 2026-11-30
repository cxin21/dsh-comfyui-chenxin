/**
 * §9 装配校验 + §13.4 执行点 1（加载期授权校验）。
 *
 * 为什么在 apply 期 fail-fast：
 *   pack 装配错误（id 重复 / dialect 错配 / 角色空 / 工具名拼错 / skill 悬空）的共同特点是
 *   **症状离根因极远**——用户看到的是「某个角色没输出」，实际原因是注册表里两个 pack 抢了
 *   同一个 id，或者 grant 里的工具名少打一个下划线。加载期一次性校验，把错误挪到启动时。
 *
 * 与 §13.5 的分工：这里只校验**声明**（静态），运行时的角色工具面强制在 RoleToolGuard。
 * 两处都做，是因为它们防的是不同的事——声明错要 fail-fast，运行时越权要拦截。
 */
import type { ModelPack } from '../kernel/pack/types.js';
import type { GrantDeclaration, ToolName, ToolOwnership } from '../kernel/grants/types.js';
import { validateGrants } from '../kernel/grants/validate.js';
import { getPackSkillContent } from '../kernel/pack/skill-registry.js';
import { packDeclaration, roleDeclaration } from '../kernel/pack/grants-decl.js';
import { assertPacks, PACKS } from './registry.js';

/**
 * 插件注册的全部工具名（14 个，与 `src/tools/*.ts` 的 `name:` 字段一一对应）。
 *
 * 为什么在这里重复一份而不从注册函数里读：注册发生在 apply 内、依赖 ctx，
 * 而校验要在**注册之前**跑（否则半注册状态更难收拾）。这份清单因此是声明式的，
 * 由 `tests/plugin/assemble.test.ts` 守住它与真实注册一致。
 */
export const REGISTERED_TOOL_NAMES: readonly ToolName[] = [
  'catalog_artist_add',
  'catalog_build',
  'catalog_relations',
  'catalog_search',
  'minimax_scenario',
  'profile_list',
  'prompt_audit',
  'prompt_author',
  'prompt_compile',
  'prompt_expand',
  'prompt_feedback',
  'prompt_reverse',
  'style_list',
  'style_save',
];

/**
 * 工具归属：这 14 个工具都由插件以 global 作用域注册，不属于任何单个 pack。
 *
 * 语义后果：pack 层的 grant（如 anima 给 writer/auditor/repairer 的 `catalog_search`）
 * 引用的是**全局工具**，所以 `validateGrants` 的 I1 判定（共享作用域不得引用角色专用工具）
 * 通过。等未来某个 pack 自带私有工具时，它的归属要写成 `{scope:'role', owner:'<pack>/<role>'}`。
 */
function globalToolOwners(): ReadonlyMap<ToolName, ToolOwnership> {
  return new Map(REGISTERED_TOOL_NAMES.map((n) => [n, { scope: 'global' as const }]));
}

/** Assert the exact tool set before the first host registration (apply-time fail-fast). */
export function assertRegisteredTools(tools: readonly { readonly name: string }[]): void {
  const actual = tools.map((tool) => tool.name);
  const duplicates = actual.filter((name, index) => actual.indexOf(name) !== index);
  const expected = new Set<string>(REGISTERED_TOOL_NAMES);
  const received = new Set(actual);
  const missing = REGISTERED_TOOL_NAMES.filter((name) => !received.has(name));
  const unexpected = [...received].filter((name) => !expected.has(name));
  if (duplicates.length || missing.length || unexpected.length || actual.length !== REGISTERED_TOOL_NAMES.length) {
    throw new Error(
      `[tool-assembly] exact_tool_set_mismatch: missing=${missing.join(',') || '-'}; ` +
        `unexpected=${unexpected.join(',') || '-'}; duplicates=${[...new Set(duplicates)].join(',') || '-'}`,
    );
  }
}

export interface AssembleOptions {
  /** 覆写 pack 清单（测试用；生产走注册表）。 */
  readonly packs?: readonly ModelPack[];
  /** DSH 已注册的 skill-A 名集合（目前无 dsh-skill 授权，缺省空集）。 */
  readonly knownDshSkills?: ReadonlySet<string>;
}

/**
 * 启动校验：先查 pack 自洽（§9），再逐 pack × 逐角色校验授权声明（§13.4 执行点 1）。
 *
 * @throws {PackAssemblyError | GrantValidationError} 任一不变式不满足时立即抛出。
 */
export function assemble(opts: AssembleOptions = {}): void {
  const packs = opts.packs ?? PACKS;
  // 1) §9 pack 自洽（对传入清单校验，测试才能构造坏 pack）
  assertPacks(packs);

  const registeredTools = new Set<ToolName>(REGISTERED_TOOL_NAMES);
  const toolOwners = globalToolOwners();
  const knownPacks = new Set(packs.map((p) => p.id));
  const knownDshSkills = opts.knownDshSkills ?? new Set<string>();

  // 2) §13.4 执行点 1：逐角色校验声明。
  //    pack 层与角色层分开校验——两层的不变式不同（pack 层禁止引用角色专用物，
  //    角色层要求 declaredBy 精确匹配），合并校验会丢掉这一区分。
  for (const pack of packs) {
    const packDecl: GrantDeclaration = packDeclaration(pack);
    validateGrants({
      pack: pack.id,
      role: '__pack__',
      declaration: packDecl,
      registeredTools,
      toolOwners,
      knownDshSkills,
      knownPacks,
      // §14.3：skill 正文是编译进包的 TS 常量，存在性查注册表而非文件系统。
      resolveSkillFile: (ref) => (getPackSkillContent(pack.id, ref) !== undefined ? ref : undefined),
    });

    for (const role of Object.keys(pack.agents.roles)) {
      validateGrants({
        pack: pack.id,
        role,
        declaration: roleDeclaration(pack.agents, role),
        registeredTools,
        toolOwners,
        knownDshSkills,
        knownPacks,
        resolveSkillFile: (ref) => (getPackSkillContent(pack.id, ref) !== undefined ? ref : undefined),
      });
    }
  }
}
