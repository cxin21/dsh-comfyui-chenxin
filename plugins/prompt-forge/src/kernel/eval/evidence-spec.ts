/**
 * 证据源规格（spec §5.3 / §7：证据适配器归 pack，kernel 只做装配）。
 *
 * 历史：`createProductionEvidenceDeps(target)` 曾按目标模型的**名字字面量**在 kernel 内
 * 分派（`if (target 名 == 'anima') …` 这类写法），并直接 import 了 anima 的 `searchCatalog`
 * 与 h3 的 `countTokensH3` —— 既违反 §2.2（kernel 不得按模型名分支），也违反 §7 方向约束
 * （kernel → pack 的反向依赖）。
 *
 * 现在「该装配哪些证据源」是 pack 自己声明的数据（§5.3 的 `DialectRubric.evidenceTools`
 * 已经是权威声明，这里补上对应的适配器工厂）。kernel 只按声明逐个装配、逐个降级，
 * 不认识任何具体模型名。
 */
import type { EvidenceDeps } from './evidence.js';

/** 证据源名称（与 `DialectRubric.evidenceTools` 的取值域一致）。 */
export type EvidenceToolName = 'catalog' | 'tokenizer' | 'aesthetics';

/** 单个证据源的适配器工厂；构造失败时该键缺省（bridge 自动剔除）。 */
export type EvidenceAdapterFactory = () => NonNullable<EvidenceDeps[EvidenceToolName]>;

export interface EvidenceSpec {
  /** 要装配的证据源（顺序无关）。 */
  tools: ReadonlyArray<EvidenceToolName>;
  /**
   * 证据源适配器工厂表。缺省的证据源视为「构造不可用」，直接跳过（不报错）——
   * 这与历史 `try { ... } catch {}` 的降级语义一致（该键不进 deps）。
   */
  adapters?: Partial<Record<EvidenceToolName, EvidenceAdapterFactory>>;
}
