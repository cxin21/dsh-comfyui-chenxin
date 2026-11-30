/**
 * anima pack 的 enrich 规格（§7：每角色 persona 归 pack 的接线点）。
 *
 * kernel 的 `runEnrich` 只保留装配骨架；此处提供一切「随模型而变」的内容：
 *   - persona（含内容分级块）
 *   - schema 追加字段（artDirection 五类卡）
 *   - 是否消费艺术指导卡库
 *   - outputLang 策略（anima 恒锁英文）
 */
import type { Rating } from '../../../../kernel/types.js';
import type { EnrichSpec } from '../../../../kernel/enrich/spec.js';
import { buildAnimaEnrichPersona, ANIMA_ENRICH_SCHEMA_EXTRAS } from './persona.js';

export function animaEnrichSpec(): EnrichSpec {
  return {
    id: 'anima',
    buildPersona: (opts?: { rating?: Rating }) => buildAnimaEnrichPersona(opts),
    schemaExtras: ANIMA_ENRICH_SCHEMA_EXTRAS,
    usesArtDirection: true,
    langPolicy: 'locked-en',
  };
}
