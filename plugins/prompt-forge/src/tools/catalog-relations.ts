import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import type { RelationsOps } from '../kernel/pack/knowledge-spec.js';
import { getPack } from '../plugin/registry.js';
import type { Config } from '../plugin/config.js';

type LogCtx = { logger?: { info?: (msg: string) => void } };
const logInfo = (ctx: Context | null, msg: string) => (ctx as unknown as LogCtx | undefined)?.logger?.info?.(msg);

/** 取选定 pack 的关系与分类面；缺失时显式失败（不得静默降级成空结果）。 */
function packKnowledge(target: string): { relations: RelationsOps; classify: (tag: string) => string } {
  const pack = getPack(target);
  if (!pack || pack.status !== 'ready') throw new Error(`DIALECT_NOT_AVAILABLE: ${target} pack 未就绪`);
  const knowledge = pack.knowledge;
  if (!knowledge?.relations) throw new Error(`${target} pack 未提供 knowledge.relations（关系覆盖层面缺失）`);
  if (!knowledge.catalog) throw new Error(`${target} pack 未提供 knowledge.catalog.classify（端点存在性判定缺失）`);
  return { relations: knowledge.relations, classify: (tag) => knowledge.catalog!.classify(tag) };
}

/** list/decide 的返回形状（kernel 契约只承诺 unknown，这里按实际实现收窄）。 */
interface ProposalRow {
  proposal_id?: string;
  status: 'candidate' | 'accepted' | 'rejected';
  [k: string]: unknown;
}
interface ProposalDecision {
  proposal_id?: string;
  status: string;
  issues?: string[];
}

interface RelationsArgs {
  target?: string;
  action?: string;
  // submit
  source_tag?: string;
  target_tag?: string;
  relation?: string;
  confidence?: number;
  rationale?: string;
  evidence?: string[];
  model?: string;
  // list
  status?: string;
  record_id?: string;
  limit?: number;
  // accept / reject
  proposal_id?: string;
}

/** overlay 计数（status 面）：candidate/accepted/rejected 三档计数 + 路径 */
function overlayStatusSummary(target: string): {
  path: string;
  exists: boolean;
  counts: Record<'candidate' | 'accepted' | 'rejected', number>;
} {
  const counts = { candidate: 0, accepted: 0, rejected: 0 };
  const rel = packKnowledge(target).relations;
  const rows = rel.list({ status: 'all', limit: 1_000_000 }) as readonly ProposalRow[];
  for (const r of rows) counts[r.status]++;
  const path = rel.path();
  let exists = false;
  try {
    rel.openDb().close();
    exists = true;
  } catch {
    exists = false;
  }
  return { path, exists, counts };
}

/** G1 tool wrapper：relation 提交/生命周期（Task 6 relations.ts）暴露为 catalog_relations。
 *  纯库零日志；本层只打 action 摘要，知识由目标 pack 提供。 */
export function registerCatalogRelationsTool(ctx: Context, _config: Config) {
  return defineTool({
    name: 'catalog_relations',
    description:
      '通过目标 pack 的 knowledge.relations 管理提案生命周期：submit / list / accept / reject / status。' +
      'submit 的端点由该 pack 的 knowledge.catalog 判定；target 缺省为 anima。',
    parameters: {
      target: { type: 'string', default: 'anima', description: '目标 pack id（默认 anima）' },
      action: { type: 'string', description: 'submit | list | accept | reject | status（必填）' },
      source_tag: { type: 'string', description: 'submit：关系起点 tag' },
      target_tag: { type: 'string', description: 'submit：关系终点 tag' },
      relation: { type: 'string', description: 'submit：parent | child | related（cooccurrence 拒收）' },
      confidence: { type: 'number', description: 'submit：0-1，缺省 0.5' },
      rationale: { type: 'string', description: 'submit：提交理由（缺省 post-authoring relation proposal）' },
      evidence: { type: 'array', description: 'submit：证据条目（缺省 ["llm-submission"]）' },
      model: { type: 'string', description: 'submit：提案来源模型标记（缺省 current-llm）' },
      status: { type: 'string', description: 'list：candidate | accepted | rejected | all（默认 all）' },
      record_id: { type: 'string', description: 'list：按端点（from 或 to）过滤' },
      limit: { type: 'integer', description: 'list：返回条数上限（默认 100）' },
      proposal_id: { type: 'string', description: 'accept / reject：提案 id（rel:…）' },
    },
    output: {
      schema: { type: 'string', description: 'JSON 字符串（action 结果；错误以可读 message 抛出）' },
      render: (_a, v) => [{ type: 'text', text: v }],
    },
    async execute(args: RelationsArgs) {
      const target = String(args.target || 'anima').trim();
      const action = String(args.action ?? '').trim();
      if (!action) throw new Error('action is required: submit | list | accept | reject | status');
      switch (action) {
        case 'submit': {
          const input = {
            source_tag: String(args.source_tag ?? ''),
            target_tag: String(args.target_tag ?? ''),
            relation: String(args.relation ?? ''),
            confidence: args.confidence,
            rationale: args.rationale,
            evidence: args.evidence,
          };
          const knowledge = packKnowledge(target);
          const r = knowledge.relations.submit(input, {
            classify: knowledge.classify,
            ...(args.model !== undefined ? { model: args.model } : {}),
          }) as ProposalDecision;
          if ('issues' in r) throw new Error(`relation submission rejected: ${r.issues?.join('; ')}`);
          logInfo(
            ctx,
            `[prompt-forge] catalog_relations submit → ${r.proposal_id} ${input.source_tag.trim()} -${input.relation.trim()}-> ${input.target_tag.trim()}`,
          );
          return JSON.stringify({ ok: true, proposal_id: r.proposal_id, status: r.status });
        }
        case 'list': {
          const status = (args.status ?? 'all') as 'candidate' | 'accepted' | 'rejected' | 'all';
          const proposals = packKnowledge(target).relations.list({
            status,
            recordId: args.record_id === undefined ? undefined : String(args.record_id),
            limit: args.limit ?? 100,
          });
          logInfo(ctx, `[prompt-forge] catalog_relations list status=${status} → ${proposals.length}`);
          return JSON.stringify({ ok: true, status, proposals });
        }
        case 'accept':
        case 'reject': {
          const proposalId = String(args.proposal_id ?? '').trim();
          if (!proposalId) throw new Error(`proposal_id is required for action=${action}`);
          const r = packKnowledge(target).relations.decide(proposalId, action) as ProposalDecision;
          logInfo(ctx, `[prompt-forge] catalog_relations ${action} → ${r.proposal_id} status=${r.status}`);
          return JSON.stringify({ ok: true, ...r });
        }
        case 'status': {
          const s = overlayStatusSummary(target);
          logInfo(
            ctx,
            `[prompt-forge] catalog_relations status → candidate=${s.counts.candidate} accepted=${s.counts.accepted} rejected=${s.counts.rejected}`,
          );
          return JSON.stringify({ ok: true, ...s, overlay: s.exists ? 'available' : 'unavailable' });
        }
        default:
          throw new Error(`unknown catalog_relations action: ${action}`);
      }
    },
  });
}
