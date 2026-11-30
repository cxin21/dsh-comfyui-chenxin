import type { SemanticBlueprint } from '../../../kernel/store/blueprint-semantic-schema.js';
import { extractConcepts } from './retrieval-pack.js';

export interface CatalogFact {
  concept: string;
  query: string;
  hits: Array<{ prompt_form: string; match_type: 'canonical' | 'alias' }>;
}
export interface AnimaFacts {
  version: 1;
  evidence: CatalogFact[];
  unresolved: Array<{ concept: string; query: string }>;
}
export type FactsSearch = (query: string) => readonly { prompt_form?: string; match_type?: string }[];

/** Deterministic catalog observations only; no LLM-authored facts or fabricated forms. */
export function buildAnimaFacts(bp: SemanticBlueprint, search: FactsSearch): AnimaFacts {
  const facts: AnimaFacts = { version: 1, evidence: [], unresolved: [] };
  const cache = new Map<string, CatalogFact['hits']>();
  for (const { concept, query } of extractConcepts(bp)) {
    let hits = cache.get(query);
    if (!hits) {
      const unique = new Map<string, CatalogFact['hits'][number]>();
      for (const hit of search(query)) {
        if ((hit.match_type !== 'canonical' && hit.match_type !== 'alias') || !hit.prompt_form?.trim()) continue;
        const fact = { prompt_form: hit.prompt_form, match_type: hit.match_type } as CatalogFact['hits'][number];
        const previous = unique.get(fact.prompt_form);
        if (!previous || fact.match_type === 'canonical') unique.set(fact.prompt_form, fact);
      }
      hits = [...unique.values()].sort((a, b) =>
        (a.match_type === b.match_type ? 0 : a.match_type === 'canonical' ? -1 : 1) ||
        (a.prompt_form < b.prompt_form ? -1 : a.prompt_form > b.prompt_form ? 1 : 0),
      ).slice(0, 5);
      cache.set(query, hits);
    }
    if (hits.length) facts.evidence.push({ concept, query, hits });
    else facts.unresolved.push({ concept, query });
  }
  return facts;
}
