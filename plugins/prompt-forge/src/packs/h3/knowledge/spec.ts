/**
 * h3 pack 的知识层访问器（spec §5.3 / §8.2）。
 *
 * ★ h3 没有 tag 词表——它的知识层只有官方 tokenizer（BPE，token 预算的权威口径）。
 *   因此这里只填 `tokenizer`，`catalog` / `build` / `relations` 留空：
 *   工具层问「这个 pack 有没有词表面」时拿到 undefined，就该报可读错误而不是静默空结果。
 * ★ 路径仍是逻辑指针（`skillDir: 'minimax-h3-prompt'` + `tokenizer.json`），
 *   由 `resolveKnowledgePath` 落物理路径。
 */
import type { KnowledgeSpec, TokenizerOps } from '../../../kernel/pack/knowledge-spec.js';
import { countTokensH3, h3Tokenizer, tokenizerMeta } from './tokenizer.js';
import { assertH3Resources, H3_KNOWLEDGE_RESOURCES } from './resources.js';

const SKILL_DIR = 'minimax-h3-prompt';

const tokenizerOps: TokenizerOps = {
  count(text: string): number {
    return countTokensH3(text).tokens;
  },
  /** 自检标识：vocab/merges/added 三元组 + manifest 对账结论。 */
  snapshotId(): string {
    const m = tokenizerMeta();
    const check = assertH3Resources();
    return `hf-bpe:vocab=${m.vocabSize},merges=${m.merges},added=${m.addedTokens},special=${m.specialTokens},manifest=${check.ok ? 'ok' : (check.reason ?? 'fail')}`;
  },
};

/** 暴露分词器本体（预算计算需要 countContext 带 referenceCount 的形态）。 */
export function h3TokenizerForBudget(): ReturnType<typeof h3Tokenizer> {
  return h3Tokenizer();
}

export const h3Knowledge: KnowledgeSpec = {
  kind: 'hf-tokenizer',
  skillDir: SKILL_DIR,
  asset: 'tokenizer.json',
  resources: H3_KNOWLEDGE_RESOURCES,
  tokenizer: tokenizerOps,
};
