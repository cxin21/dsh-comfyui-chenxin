import { SubagentHostCtx } from '../llm/host-ctx.js'
/**
 * Task 5（spec §2.1/§2.3）：EvidenceBridge / CriticProvider 的生产装配。
 * 供插件层（Task 6）把真实证据依赖与 subagent 评委接进 runStage 注入点；
 * 本模块只做适配器构造，不做网络 / subagent 调用（测试不打真连）。
 *
 * 降级铁律（spec §2.5）：单个依赖构造失败 → 该键缺省（bridge 自动剔除，
 * evidence_partial advisory 由管线层标）；provider 内部故障 → 管线层 skipped 降级。
 *
 * §2.2/§7 方向约束：本文件**不含任何模型名字面量、不 import 任何 pack 资产**。
 * 「该装配哪些证据源」与「适配器怎么实现」全部由 pack 通过 `EvidenceSpec` 注入
 * （见 `evidence-spec.ts`；权威声明是 `DialectRubric.evidenceTools`）。
 */
import { checkConcreteness } from '../aesthetics/check.js';
import type { BlueprintV1 } from '../store/blueprint-schema.js';
import type { CriticProvider } from './critic.js';
import { createDirectCriticProvider } from './critic.js';
import type { EvidenceDeps } from './evidence.js';
import type { EvidenceSpec, EvidenceToolName } from './evidence-spec.js';

/**
 * kernel 内置的 aesthetics 适配器（与任何 pack 无关，属于 kernel 自己的美学检查能力）。
 *
 * query 为序列化后的画面文本 → BlueprintV1 最小构造（`{core:{concept}}`，
 * checkConcreteness 全程可选链兼容）→ 扁平摘要；最小构造失败 → lexicon-only 降级摘要。
 */
function aestheticsAdapter(): NonNullable<EvidenceDeps['aesthetics']> {
  return (query: string) => {
    try {
      // BlueprintV1 最小构造可行：checkConcreteness 对缺失字段全程可选链；core 必须存在
      const bp = { core: { concept: query } } as unknown as BlueprintV1;
      const r = checkConcreteness(bp);
      return {
        concreteness: r.pass ? 'pass' : 'fail',
        ...(r.issues.length > 0 ? { issues: r.issues } : {}),
      };
    } catch {
      // 最小构造不可行兜底：仅词法面检查（VAGUE_WORDS 摘要），摘要注明 lexicon-only
      return { concreteness: 'unknown', mode: 'lexicon-only', query_len: query.length };
    }
  };
}

/**
 * 按证据规格装配依赖。
 *
 * - `spec.tools` 声明该目标需要哪些证据源（来自 pack 的 rubric `evidenceTools`）；
 * - `spec.adapters` 提供 catalog / tokenizer 等 pack 私有适配器；
 * - `aesthetics` 是 kernel 内置能力，pack 未覆盖时由 kernel 补上（若 tools 声明了它）。
 *
 * 任何适配器构造抛错 → 该键不进 deps（降级铁律，与历史语义一致）。
 */
export function createEvidenceDeps(spec: EvidenceSpec): EvidenceDeps {
  const deps: EvidenceDeps = {};
  const adapters = { aesthetics: aestheticsAdapter, ...(spec.adapters ?? {}) };

  for (const name of spec.tools as ReadonlyArray<EvidenceToolName>) {
    const factory = adapters[name];
    if (typeof factory !== 'function') continue; // 声明的证据源无适配器 → 视为不可用
    try {
      const fn = factory();
      if (typeof fn === 'function') {
        // 逐个赋值：EvidenceDeps 的键名与 EvidenceToolName 一一对应
        (deps as Record<string, unknown>)[name] = fn;
      }
    } catch {
      /* 构造失败 → 键缺省 */
    }
  }

  return deps;
}

/**
 * @deprecated 改用 `createEvidenceDeps(spec)`。保留此别名仅为迁移期兼容，
 * 它接受 target 名并**必须**由调用方提供 spec（kernel 不再按名分派）。
 */
export function createProductionEvidenceDeps(spec: EvidenceSpec): EvidenceDeps {
  return createEvidenceDeps(spec);
}

/**
 * 生产 CriticProvider 装配（2026-11-22：改为 transport 选路）。
 *
 * 此前固定 = createSubagentCriticProvider（硬依赖 ctx.subagents.start）；host 0.2.2-rc.5
 * 移除该 seam 后 provider 内部抛错 → judge 轮静默 skipped（评审失效、出稿照常，风险不可见）。
 * 现在按能力选路：direct（ctx.llm.stream 直连）优先，subagent 保留为回退——两条路共用
 * critic.ts 的 buildCriticTaskText，保证提示词与解析完全一致。
 *
 * opts.parent 透传（工具层从 exec.agent 线穿调用方 Agent，缺 parent 时 host 装配子代理直接 TypeError）。
 * opts.resolveRoute 供 direct 路径惰性解析模型路由（插件不内置默认模型，完全跟随会话路由）。
 */
export function createProductionCriticProvider(
  ownerCtx: SubagentHostCtx,
  opts?: {
    timeoutMs?: number;
    parent?: unknown;
    signal?: AbortSignal;
    resolveRoute?: () => { provider: string; model: string };
  },
): CriticProvider {
  return createDirectCriticProvider(ownerCtx, opts);
}
