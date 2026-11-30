import { assertKnowledge, type AssetCheck } from '../../../kernel/resources/manifest.js';
import type { KnowledgeResourceSpec } from '../../../kernel/pack/knowledge-spec.js';

/** Checked resource contract shared by Anima readiness and its local diagnostics. */
export const ANIMA_KNOWLEDGE_RESOURCES: readonly KnowledgeResourceSpec[] = [
  {
    kind: 'catalog-sqlite',
    skillDir: 'anima-prompt-v1',
    asset: 'tag-catalog.sqlite',
    manifestAsset: 'manifest.json',
    packId: 'anima',
  },
];

export function assertAnimaResources(): AssetCheck {
  return assertKnowledge({ resources: ANIMA_KNOWLEDGE_RESOURCES });
}
