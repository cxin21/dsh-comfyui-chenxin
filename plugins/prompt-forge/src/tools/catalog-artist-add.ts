/**
 * catalog_artist_add（M4 T1，spec §13 延伸）——overlay 画师存在性登记，零 LLM。
 * 背景：M2 五批 authoring 中 miss/fuzzy 画师（xu beihong、good smile company 等）无法走
 * catalog_relations（端点存在性前置校验）——本工具补齐「验证失败→登记→catalog_search 复验」
 * 闭环，authoring 不再有死路。
 * 语义定夺（测试钉死）：①overlay 同库新表 artist_registry（与 relation_proposals 同一
 * overlay sqlite，源 tags.sqlite 零改动）②catalog_search 消费：canonical/alias 零命中时
 * 以 match_type 'alias' + source 'overlay_artist_registry' 返回（填隙，永不遮蔽真命中）
 * ③evidence 必填非空（防 LLM 灌水，无缺省）④幂等 = UPSERT 更新 evidence/confidence。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import type { RelationsOps } from '../kernel/pack/knowledge-spec.js';
import { getPack } from '../plugin/registry.js';
import type { Config } from '../plugin/config.js';

type LogCtx = { logger?: { info?: (msg: string) => void } };
const logInfo = (ctx: Context | null, msg: string) => (ctx as unknown as LogCtx | undefined)?.logger?.info?.(msg);

/** 取选定 pack 的关系面；缺失或未就绪时显式失败。 */
function packRelations(target: string): RelationsOps {
  const pack = getPack(target);
  if (!pack || pack.status !== 'ready') throw new Error(`DIALECT_NOT_AVAILABLE: ${target} pack 未就绪`);
  if (!pack.knowledge?.relations) throw new Error(`${target} pack 未提供 knowledge.relations（画师登记面缺失）`);
  return pack.knowledge.relations;
}

/** registerArtist 的返回形状（kernel 契约只承诺 unknown）。 */
interface ArtistRecord {
  created: boolean;
  name: string;
  name_normalized: string;
  confidence: number;
  evidence: readonly unknown[];
}

/** 纯写面（无 LLM）：catalog_artist_add → JSON 摘要 */
export function registerCatalogArtistAddTool(ctx: Context, _config: Config) {
  return defineTool({
    name: 'catalog_artist_add',
    description:
      '通过目标 pack 的 knowledge.relations 登记画师到 overlay（不修改源 catalog）；evidence 必填非空，重复登记幂等。target 缺省为 anima。',
    parameters: {
      target: { type: 'string', default: 'anima', description: '目标 pack id（默认 anima）' },
      name: { type: 'string', description: '画师名（裸名，与 artist_hints 库约定一致）' },
      evidence: { type: 'array', description: '证据条目（必填非空：画师存在的真实证据链，如出典页面/任务记录）' },
      confidence: { type: 'number', description: '0-1，缺省 0.5' },
      model: { type: 'string', description: '登记来源模型标记（缺省 null）' },
    },
    output: {
      schema: {
        type: 'string',
        description: 'JSON {ok,created,name,name_normalized,confidence,evidence_count,registry_size}',
      },
      render: (_a, v) => [{ type: 'text', text: v }],
    },
    async execute(args: { target?: string; name?: string; evidence?: string[]; confidence?: number; model?: string }) {
      const target = String(args.target || 'anima').trim();
      const rel = packRelations(target);
      const r = rel.registerArtist({
        name: String(args?.name ?? ''),
        evidence: Array.isArray(args?.evidence) ? args.evidence.map((e) => String(e)) : [],
        confidence: args?.confidence,
        model: args?.model === undefined ? undefined : String(args.model),
      }) as ArtistRecord;
      logInfo(
        ctx,
        `[prompt-forge] catalog_artist_add → ${r.name_normalized} created=${r.created} evidence=${r.evidence.length}`,
      );
      return JSON.stringify({
        ok: true,
        created: r.created,
        name: r.name,
        name_normalized: r.name_normalized,
        confidence: r.confidence,
        evidence_count: r.evidence.length,
        registry_size: rel.listArtists(1_000_000).length,
      });
    },
  });
}
