// settings-namespace —— dsh-settings 0.1.x 时代 `settingsNamespace` 的本地等价实现。
//
// 为什么不能继续从 `@deepseek-ai/dsh-settings` 静态 import 它：
//   * 宿主按自己的版本解析 `@deepseek-ai/dsh-settings`（插件自己 node_modules 里的
//     0.1.1-rc.2 副本不会被优先命中）；
//   * 宿主 dsh-settings 0.2.2-rc.5 已经**不再导出** `settingsNamespace`
//     （现导出面只剩 SettingsConflictError / SettingsForms / redactSecrets）。
//   * ESM 的命名导入在链接期解析：少一个导出就是整棵模块图 SyntaxError，
//     Entry._init() 把它吞成「fiber undefined」，注册表报
//     `prompt-forge (…): never started`，预设里 14 个工具一个都不出现。
//     见 docs/KNOWN-ISSUES.md #33。
//
// 语义对齐 0.1.1-rc.2 的实现：它只是一个「校验命名空间名并返回」的纯函数
// （namespace 本身是普通字符串），因此本地复刻不会改变任何运行时行为。

// 仅类型引入：命名空间名的 branded 类型来自 dsh-settings 的类型面（运行时不 import）。
import type { SettingsNamespace as HostSettingsNamespace } from '@deepseek-ai/dsh-settings';

/** 命名空间名（0.1.x 里是 branded string，运行时就是普通字符串）。 */
export type SettingsNamespace = HostSettingsNamespace;

/** 0.1.x 的 SettingsScope<T>：已注册 namespace 的 owner 句柄。 */
export interface SettingsScope<T> {
  /** 当前解析值：schema 默认值，然后 base，然后用户层。 */
  get(): T;
  /** 观察该 namespace 已提交的变化，返回取消订阅的 disposer。 */
  watch(callback: (next: T, prev: T) => void | Promise<void>): () => void;
  /** 把局部补丁并入用户层并持久化。 */
  update(patch: object): Promise<void>;
  /** 整体替换用户层。 */
  replace(section: object): Promise<void>;
}

/** 与 0.1.1-rc.2 同款命名空间名约束。 */
const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * 校验命名空间名并返回它（0.1.1-rc.2 `settingsNamespace` 的等价物）。
 * @param value - 命名空间名。
 * @returns 同一个命名空间名（带类型收窄）。
 */
export function settingsNamespace(value: string): SettingsNamespace {
  if (!NAMESPACE_PATTERN.test(value)) {
    throw new TypeError(
      `settings namespace "${value}" must match ${String(NAMESPACE_PATTERN)}`,
    );
  }
  return value as SettingsNamespace;
}
