/**
 * anima pack 的评审证据规格（§5.3 / §7：证据适配器归 pack）。
 *
 * 权威声明来自 rubric：`ANIMA_RUBRIC.evidenceTools = ['catalog','aesthetics']`
 * ——anima 需要 tag 词表证据（catalog 命中率/合法性）与美学具体性检查。
 *
 * `searchCatalog` 是 anima 的 tag 词表查询器（137 万行 tags.sqlite 的访问层），
 * 只有 anima 有这个证据源；h3 自然语言分镜无 tag 概念，因此 h3 侧不装配 catalog。
 */
import type { EvidenceSpec } from '../../kernel/eval/evidence-spec.js';
import { searchCatalog } from './knowledge/catalog.js';

export function animaEvidenceSpec(): EvidenceSpec {
  return {
    tools: ['catalog', 'aesthetics'],
    adapters: {
      catalog: () =>
        async (query: string) => {
          // searchCatalog 现为 async 公共入口（spec §3.2）：auto 级联末位含 semantic 层；
          // EvidenceDeps.catalog 本就允许 Promise（evidence.ts 桥层 await），适配器直接透传
          const hits = await searchCatalog(query);
          if (!Array.isArray(hits)) return [];
          return hits.map((h) => ({
            tag: h.prompt_form ?? h.raw ?? query,
            kind: h.match_type,
            count: typeof h.usage_count === 'number' ? h.usage_count : 0,
          }));
        },
    },
  };
}
