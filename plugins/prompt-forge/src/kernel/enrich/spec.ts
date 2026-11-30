/**
 * enrich 规格（spec §7「每角色 persona 归 pack」的接线点）。
 *
 * 历史：`runEnrich` / `buildEnrichPersona` 曾以目标模型的**名字字面量**在 kernel 内分派，
 * 把两份角色 persona、artDirection 段、outputLang 策略全部写死在 kernel 里。
 * 这违反 §7 共享判定表（「每角色 persona+outputSchema」属 pack）与 kernel→pack 方向约束。
 *
 * 现在 kernel 只保留「装配骨架 + 降级铁律」，所有按模型而变的内容由调用方注入
 * `EnrichSpec`：
 *   - persona 文本           → pack
 *   - schema 追加字段（artDirection 等）→ pack
 *   - 是否消费艺术指导卡库    → pack
 *   - outputLang 策略        → pack
 *
 * kernel 不认识任何具体模型名：`EnrichSpec.id` 只用于 prompt 里的 `target=` 标注与
 * 诊断信息，**不参与任何分支判断**（kernel 内不出现对 id 的字面量比较）。
 */
import type { Rating } from '../types.js';

/** outputLang 策略：anima 恒锁英文；h3 显式优先、否则按 userInput 探测。 */
export type EnrichLangPolicy = 'locked-en' | 'explicit-or-detect';

export interface EnrichSpec {
  /**
   * 规格标识，会写进 user 段的 `target=` 行。
   * 仅作标注用途——kernel 不得据此分支。
   */
  id: string;
  /** 角色 persona（内容完全由 pack 提供；kernel 只做拼接）。 */
  buildPersona(opts?: { rating?: Rating }): string;
  /** 追加到 JSON Schema 尾部的字段片段（如 artDirection 五类卡）；空串表示不追加。 */
  schemaExtras?: string;
  /** 是否消费艺术指导卡库（决定是否渲染卡库菜单、是否回写调用方指定卡）。 */
  usesArtDirection?: boolean;
  /** outputLang 取值策略。 */
  langPolicy: EnrichLangPolicy;
}
