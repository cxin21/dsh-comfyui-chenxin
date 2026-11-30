import { defineTool } from '@deepseek-ai/dsh-tools';
import type { CatalogQueryShape } from '../kernel/pack/knowledge-spec.js';
import { getPack } from '../plugin/registry.js';
import type { Config } from '../plugin/config.js';
import type { Context } from '@deepseek-ai/cordis';

/** 通过选定 pack 的知识访问器取 catalog；缺失时显式失败，不能伪装成空结果。 */
function packCatalog(target: string) {
  const pack = getPack(target);
  if (!pack || pack.status !== 'ready') throw new Error(`DIALECT_NOT_AVAILABLE: ${target} pack 未就绪`);
  if (!pack.knowledge?.catalog) throw new Error(`${target} pack 未提供 knowledge.catalog（词表面缺失）`);
  return pack.knowledge.catalog;
}

/** 纯查询（无 LLM）：经目标 pack 的 knowledge.catalog 检索 → JSON 字符串 */
export function registerCatalogSearchTool(_ctx: Context, _config: Config) {
  return defineTool({
    name: 'catalog_search',
    description:
      '通过目标 pack 的 knowledge.catalog 查询（canonical/alias/fuzzy/semantic/miss 由 pack 决定）；默认 anima。返回命中列表与 overlay 状态。',
    parameters: {
      target: { type: 'string', default: 'anima', description: '目标 pack id（默认 anima）' },
      tag: { type: 'string', description: '待查询标签（必填）' },
      mode: {
        type: 'string',
        default: 'auto',
        description: 'auto（canonical→alias→fuzzy→semantic 级联）/ exact（无 fuzzy，无 semantic）',
      },
      limit: { type: 'integer', default: 5, description: '返回命中数上限（1-20）' },
    },
    output: {
      schema: {
        type: 'string',
        description:
          'JSON 字符串 {hits[].candidate, hits[].score?, hits[].text_source?, advisories?, manifest, overlay}',
      },
      render: (_a, v) => [{ type: 'text', text: v }],
    },
    async execute(args: { target?: string; tag?: string; mode?: string; limit?: number }) {
      const target = String(args.target || 'anima').trim();
      const tag = String(args.tag ?? '').trim();
      if (!tag) throw new Error('tag is required');
      const mode = (args.mode === 'exact' ? 'exact' : 'auto') as CatalogQueryShape['mode'];
      let limit = args.limit ?? 5;
      if (!(limit >= 1 && limit <= 20)) limit = 5;
      const catalog = packCatalog(target);
      const { hits, advisories: normAdvisories } = await catalog.searchWithMeta(tag, {
        mode,
        limit,
      });
      const status = catalog.overlayStatus();
      // G5：fuzzy 命中仅作候选参考；usage_count 低于采纳阈值时给出 advisory。
      // spec §3.2：semantic 命中的 score/text_source 透传进 result.hits（显式列出契约字段，
      // 防未来映射重构静默丢字段）；candidate 标记仍只认 fuzzy。
      const flagged = hits.map((h) => ({
        ...h,
        candidate: h.match_type === 'fuzzy',
        ...(h.score !== undefined ? { score: h.score } : {}),
        ...(h.text_source !== undefined ? { text_source: h.text_source } : {}),
      }));
      const advisories = [
        ...normAdvisories,
        ...flagged
          .filter((h) => h.match_type === 'fuzzy' && (h.usage_count ?? 0) < 1000)
          .map((h) => `fuzzy_below_threshold: usage_count=${h.usage_count ?? 0} 低于采纳阈值 1000，仅作候选参考`),
      ];
      return JSON.stringify({
        hits: flagged,
        advisories: advisories.length > 0 ? advisories : undefined,
        manifest: catalog.lastManifestCheck(),
        overlay: {
          status,
          advisory:
            status === 'available'
              ? undefined
              : `overlay_unavailable：${target} pack 的关系覆盖层未启用——启用该 pack 的 relation overlay 后可见 overlay 命中`,
        },
      });
    },
  });
}
