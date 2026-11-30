/**
 * 蓝图确定性预修的**通用层**（kernel，零方言知识）。
 *
 * §11 Level 1 预修分两步：
 *   1) 形状净化——LLM 产物不可信（enrich patch 可携带缺 target / 非法 severity 的负向条目），
 *      投影前一律丢弃并留痕。这一步与方言无关，归 kernel。
 *   2) 方言约束合法化——duration 上下界、max_shots 都来自**该 pack 的方言包声明**，归 pack。
 *
 * 因此 kernel 只提供第 1 步；各 pack 的 `preflightRepair` 组合「本函数 + 自己的方言约束」。
 */
import type { BlueprintV1 } from './blueprint-schema.js';

/** 丢弃形状非法的负向条目并留痕；无非法条目时原样返回同一个对象引用（零克隆）。 */
export function sanitizeNegatives(bp: BlueprintV1): { bp: BlueprintV1; repairs: string[] } {
  const negatives = Array.isArray(bp.core.negative) ? bp.core.negative : [];
  const validNegatives = negatives.filter((n) => {
    if (n == null || typeof n !== 'object') return false;
    const t = (n as { target?: unknown }).target;
    const s = (n as { severity?: unknown }).severity;
    return typeof t === 'string' && t.trim().length > 0 && (s === 'soft' || s === 'hard');
  });
  if (validNegatives.length !== negatives.length) {
    const dropped = negatives.length - validNegatives.length;
    return {
      bp: { ...bp, core: { ...bp.core, negative: validNegatives } },
      repairs: [`negative_invalid_dropped:${dropped}`],
    };
  }
  return { bp, repairs: [] };
}
