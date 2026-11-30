/**
 * 轻量语言探测（kernel 共享，零 pack 依赖）。
 *
 * 从 `pe-framework/dialect/h3.ts` 上移：原先 enrich 引擎为判断 brief 的输出语言
 * 而 import h3 方言模块，构成 kernel → h3 pack 的反向依赖（违反 §7 共享判定表
 * 的方向约束）。语言探测本身与任何模型无关，属 LLM 传输层工具。
 *
 * 判定顺序：假名优先于汉字——含任何假名（ひらがな/カタカナ）即日文，
 * 混合日文「雨の夜の江南园林」不再误判中文（Round7 T3）。
 */

const CJK = /[\u4e00-\u9fff]/;
const KANA = /[\u3040-\u30ff]/;

/** 返回 '日本語' | '中文' | 'English'（历史返回形态，调用方按此映射）。 */
export function detectLanguage(text: string): string {
  if (KANA.test(text)) return '日本語';
  if (CJK.test(text)) return '中文';
  return 'English';
}
