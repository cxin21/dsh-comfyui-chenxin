/**
 * pack-skill 注册表（§14.1 skill-B 的运行时载体）。
 *
 * ## 为什么需要注册表而不是直接读文件
 *
 * §14.3 的载体决策：角色/pack 的 skill 片段是 **`.ts` 字符串常量**，不是 `.md`。
 * 原因是构建事实——`npm run build` 就是 `tsc`，不复制非 TS 资源，`.md` 放 `src/`
 * 里不会进 `dist/`，运行时读不到。
 *
 * 于是「skill 内容」在运行时是一个**已编译进包的字符串**，需要一个地方按
 * `(pack, ref)` 取回它。这就是本注册表：pack 在自己的模块里注册，kernel 按 ref 查。
 *
 * ## 与 §14.2 三条不变式的关系
 *
 * 注册表只负责「按 ref 取内容」，**不负责**判断 ref 的作用域归属——那是
 * `validateGrants`（I1/I2）与路径解析器（I3）的职责。两者分开的好处：
 * 校验可以在没有真实文件的情况下全 mock 测试。
 */
import type { PackId } from '../grants/types.js';

const REGISTRY = new Map<string, string>();

function key(pack: PackId, ref: string): string {
  return `${pack}::${ref}`;
}

/**
 * 注册一条 pack-skill 内容。
 *
 * @param pack pack id
 * @param ref 相对 pack 根的路径（例：`agents/_shared/skill/anchor-validation.ts`）
 * @param content skill 正文（Markdown 文本）
 */
export function registerPackSkill(pack: PackId, ref: string, content: string): void {
  REGISTRY.set(key(pack, ref), content);
}

/** 取一条 skill 正文；未注册返回 undefined（调用方按「缺失」处理，不抛）。 */
export function getPackSkillContent(pack: PackId, ref: string): string | undefined {
  return REGISTRY.get(key(pack, ref));
}

/** 批量取：只返回已注册的项（缺失的静默跳过——与 `buildSkillPreamble` 的容错一致）。 */
export function getPackSkillContents(pack: PackId, refs: readonly string[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const ref of refs) {
    const content = REGISTRY.get(key(pack, ref));
    if (content !== undefined) out.set(ref, content);
  }
  return out;
}

/** 该 pack 注册过的全部 ref（观测/测试用）。 */
export function listPackSkillRefs(pack: PackId): readonly string[] {
  const prefix = `${pack}::`;
  return [...REGISTRY.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
}

/** 测试专用：清空注册表（其余代码禁止调用）。 */
export function clearPackSkillsForTest(): void {
  REGISTRY.clear();
}
