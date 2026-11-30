/**
 * h3 pack 的 enrich 规格（§7：每角色 persona 归 pack 的接线点）。
 *
 * kernel 的 `runEnrich` 只保留装配骨架；此处提供一切「随模型而变」的内容：
 *   - persona（无内容分级块）
 *   - 无 schema 追加字段（h3 不做美学升级）
 *   - 不消费艺术指导卡库
 *   - outputLang 策略（explicit-or-detect）
 */
import type { EnrichSpec } from '../../../../kernel/enrich/spec.js';
import { buildH3EnrichPersona } from './persona.js';

export function h3EnrichSpec(): EnrichSpec {
  return {
    id: 'h3',
    buildPersona: () => buildH3EnrichPersona(),
    usesArtDirection: false,
    langPolicy: 'explicit-or-detect',
  };
}
