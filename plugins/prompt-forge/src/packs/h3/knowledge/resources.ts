import { assertKnowledge, type AssetCheck } from '../../../kernel/resources/manifest.js';
import type { KnowledgeResourceSpec } from '../../../kernel/pack/knowledge-spec.js';

/** Checked tokenizer snapshot contract shared by H3 readiness and local diagnostics. */
export const H3_KNOWLEDGE_RESOURCES: readonly KnowledgeResourceSpec[] = [
  {
    kind: 'hf-tokenizer',
    skillDir: 'minimax-h3-prompt',
    asset: 'tokenizer.json',
    manifestAsset: 'manifest.json',
    snapshotId: 'h3-qwen3-vl',
    packId: 'h3',
  },
];

export function assertH3Resources(): AssetCheck {
  return assertKnowledge({ resources: H3_KNOWLEDGE_RESOURCES });
}
