/**
 * h3 pack 的评审证据规格（§5.3 / §7：证据适配器归 pack）。
 *
 * 权威声明来自 rubric：`H3_RUBRIC.evidenceTools = ['tokenizer','aesthetics']`
 * ——h3 需要 H3 tokenizer 计数证据（prompt 长度预算）+ 美学具体性检查；
 * **不含 catalog**（h3 方言未声明 catalog 工具，自然语言分镜无 tag 概念）。
 */
import type { EvidenceSpec } from '../../kernel/eval/evidence-spec.js';
import { countTokensH3 } from './knowledge/tokenizer.js';

export function h3EvidenceSpec(): EvidenceSpec {
  return {
    tools: ['tokenizer', 'aesthetics'],
    adapters: {
      tokenizer: () => (query: string) => {
        const r = countTokensH3(query) as { tokens?: number; ids?: number[] };
        if (typeof r?.tokens === 'number' && Number.isFinite(r.tokens)) {
          return { tokens: r.tokens, ...(r.ids !== undefined ? { ids: r.ids } : {}) };
        }
        // T2 carry：恒带 tokens；undefined → 0 并标 estimate
        return { tokens: 0, estimate: true };
      },
    },
  };
}
