/**
 * 生成迁移映射 mapping.json：src/pe-framework/**  →  src/kernel/** | src/packs/<id>/**
 *
 * 依据：docs/specs/2026-11-25-model-pack-architecture.md §3 目标目录 + §4 旧→新映射
 *      + docs/specs/2026-11-25-role-design-adjudication.md 裁定。
 *
 * 原则：
 *   1. 每源文件恰好一个目标（KEEP-WHOLE）。混合两个 pack 的文件暂整体落在主使用者处，
 *      在 docs/packs/*.md 的「迁移偏差」节显式登记为待拆（避免一次拆文件造成不可编译中间态）。
 *   2. 目标路径全部是插件根相对、正斜杠。
 *   3. `src/pe-framework/index.ts`（barrel）不映射——迁移完成后删除，调用方改指具体模块。
 *
 * 用法：node scripts/gen-mapping.mjs            → 写 scripts/mapping.json + 打印统计
 *       node scripts/gen-mapping.mjs --stdout   → 只打印，不写文件
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const P = 'src/pe-framework'

/** [源（相对 P）, 目标（插件根相对）, 备注?] */
const TABLE = [
  // ── kernel：类型与通用文本 ────────────────────────────────────────────
  ['types.ts', 'src/kernel/types.ts'],
  ['tokens.ts', 'src/kernel/tokens.ts'],

  // ── kernel/llm：LLM 传输、子代理运行器、任务文本骨架 ──────────────────
  ['llm/cancel.ts', 'src/kernel/llm/cancel.ts'],
  ['llm/host-ctx.ts', 'src/kernel/llm/host-ctx.ts'],
  ['llm/json-extract.ts', 'src/kernel/llm/json-extract.ts'],
  ['llm/subagent-text.ts', 'src/kernel/llm/subagent-text.ts'],
  ['llm/subagent-tool-runner.ts', 'src/kernel/llm/subagent-tool-runner.ts'],
  ['llm/subagent-v2.ts', 'src/kernel/llm/subagent-v2.ts'],
  ['llm/task-text.ts', 'src/kernel/llm/task-text.ts'],
  ['llm/transport.ts', 'src/kernel/llm/transport.ts'],
  ['intent/subagent-provider.ts', 'src/kernel/llm/subagent-provider.ts',
    '子代理 one-shot 运行器参数（DEFAULT_SUBAGENT_TIMEOUT_MS 被 critic 依赖），属传输层'],

  // ── kernel/workflow：WorkflowEngine ────────────────────────────────────
  ['workflow/engine.ts', 'src/kernel/workflow/engine.ts'],
  ['workflow/guard.ts', 'src/kernel/workflow/guard.ts'],
  ['workflow/registry.ts', 'src/kernel/workflow/registry.ts'],
  ['workflow/types.ts', 'src/kernel/workflow/types.ts'],

  // ── kernel/safety：分级预检与硬边界 ───────────────────────────────────
  ['safety/boundaries.ts', 'src/kernel/safety/boundaries.ts'],
  ['safety/rating.ts', 'src/kernel/safety/rating.ts'],

  // ── kernel/envelope：信封（工具出口契约，§5.4）───────────────────────
  ['render/envelope.ts', 'src/kernel/envelope/index.ts'],

  // ── kernel/stage：阶段执行器 ─────────────────────────────────────────
  ['pipeline/types.ts', 'src/kernel/stage/types.ts'],
  ['pipeline/runStage.ts', 'src/kernel/stage/run-stage.ts'],

  // ── kernel/eval：评审是机械（§7）─────────────────────────────────────
  ['eval/critic.ts', 'src/kernel/eval/critic.ts'],
  ['eval/evidence.ts', 'src/kernel/eval/evidence.ts'],
  ['eval/rubrics/contract.ts', 'src/kernel/eval/rubric-contract.ts'],
  ['pipeline/judge-assembly.ts', 'src/kernel/eval/judge-assembly.ts',
    '含 target 分支的评审装配，P2 改为由 pack 提供 rubric 后消除'],

  // ── kernel/store：蓝图与反馈持久化 ───────────────────────────────────
  ['blueprint/schema.ts', 'src/kernel/store/blueprint-schema.ts'],
  ['blueprint/semantic-schema.ts', 'src/kernel/store/blueprint-semantic-schema.ts'],
  ['blueprint/repo.ts', 'src/kernel/store/blueprint-repo.ts'],
  ['blueprint/analyzer.ts', 'src/kernel/store/blueprint-analyzer.ts',
    '混 BLUEPRINT_PERSONA 与 ANIMA_BLUEPRINT_PERSONA，待拆'],
  ['blueprint/project.ts', 'src/kernel/store/blueprint-project.ts',
    '混 projectToH3 与 projectToAnima，待拆到各 pack pipeline'],
  ['feedback/store.ts', 'src/kernel/store/feedback-store.ts'],
  ['feedback/vocab.ts', 'src/kernel/store/feedback-vocab.ts',
    '按目标分标签表，待拆到各 pack'],

  // ── kernel/captain：决策分配是机械（§7）─────────────────────────────
  ['captain/plan.ts', 'src/kernel/captain/plan.ts'],
  ['captain/resolve.ts', 'src/kernel/captain/resolve.ts'],

  // ── kernel/styles：结构共享，目录各自 ────────────────────────────────
  ['styles/schema.ts', 'src/kernel/styles/schema.ts'],
  ['styles/registry.ts', 'src/kernel/styles/registry.ts'],
  ['styles/apply.ts', 'src/kernel/styles/apply.ts'],

  // ── kernel/resources：知识资产定位与自检 ─────────────────────────────
  ['resources/manifest.ts', 'src/kernel/resources/manifest.ts',
    'assertAnimaCatalog/assertH3Tokenizer 待泛化为 assertKnowledge(spec)'],
  ['resources/resolve.ts', 'src/kernel/resources/resolve.ts'],

  // ── kernel/audit：报告装配（规则本身属 pack）─────────────────────────
  ['audit/index.ts', 'src/kernel/audit/index.ts'],
  ['audit/report.ts', 'src/kernel/audit/report.ts'],

  // ── kernel/dialect：方言契约与注册机制 ───────────────────────────────
  ['dialect/contract.ts', 'src/kernel/dialect/contract.ts'],
  ['dialect/registry.ts', 'src/kernel/dialect/registry.ts'],
  ['dialect/package.ts', 'src/kernel/dialect/package.ts'],

  // ── kernel/continue：通用续写 ────────────────────────────────────────
  ['continue/contract.ts', 'src/kernel/continue/contract.ts'],
  ['continue/engine.ts', 'src/kernel/continue/engine.ts'],
  ['continue/index.ts', 'src/kernel/continue/index.ts'],
  ['continue/inspect.ts', 'src/kernel/continue/inspect.ts'],
  ['continue/merge.ts', 'src/kernel/continue/merge.ts'],

  // ── kernel：模型能力 / 设置命名空间 / 媒体身份 / 配置文件 ─────────────
  ['model-capabilities/capabilities.ts', 'src/kernel/model-capabilities/capabilities.ts'],
  ['model-capabilities/families.ts', 'src/kernel/model-capabilities/families.ts'],
  ['model-capabilities/index.ts', 'src/kernel/model-capabilities/index.ts'],
  ['compat/settings-namespace.ts', 'src/kernel/compat/settings-namespace.ts'],
  ['media/identity.ts', 'src/kernel/media/identity.ts'],
  ['profiles/storage-v2.ts', 'src/kernel/profiles/storage-v2.ts'],

  // ── kernel/optimize：参数搜索骨架（仅测试与离线评估使用）─────────────
  ['optimize/harness.ts', 'src/kernel/optimize/harness.ts'],
  ['optimize/loop.ts', 'src/kernel/optimize/loop.ts'],
  ['optimize/mutate.ts', 'src/kernel/optimize/mutate.ts'],
  ['optimize/report.ts', 'src/kernel/optimize/report.ts'],

  // ── kernel/sanitize：模型无关清洗 ────────────────────────────────────
  ['sanitize/joy-extra.ts', 'src/kernel/sanitize/joy-extra.ts'],
  ['sanitize/model-specific.ts', 'src/kernel/sanitize/model-specific.ts'],

  // ── kernel/aesthetics：艺术指导资产与保真校验 ────────────────────────
  ['aesthetics/check.ts', 'src/kernel/aesthetics/check.ts'],
  ['aesthetics/lexicon.ts', 'src/kernel/aesthetics/lexicon.ts'],
  ['aesthetics/recommend.ts', 'src/kernel/aesthetics/recommend.ts'],

  // ── kernel/enrich：艺术指导卡库（共享资产）与 brief 层 ────────────────
  ['enrich/art-direction.ts', 'src/kernel/enrich/art-direction.ts',
    '36 卡艺术指导库，anima/h3 共用'],
  ['enrich/brief.ts', 'src/kernel/enrich/brief.ts'],
  ['enrich/engine.ts', 'src/kernel/enrich/engine.ts',
    'M5 后退出默认路径，仍被 blueprint/blueprint_id 路径使用'],
  ['enrich/personas.ts', 'src/kernel/enrich/personas.ts',
    'buildEnrichPersona 内部按 target 分支，待拆到各 pack'],

  // ── kernel/enrichment：蓝图 v0→v1 美学扩展（与 enrich/ 并存的两套）────
  ['enrichment/art-direction-apply.ts', 'src/kernel/enrichment/art-direction-apply.ts'],
  ['enrichment/engine.ts', 'src/kernel/enrichment/engine.ts'],
  ['enrichment/style.ts', 'src/kernel/enrichment/style.ts'],

  // ── packs/anima：dialect ────────────────────────────────────────────
  ['dialect/anima.ts', 'src/packs/anima/dialect/index.ts',
    '待按 §4 拆为 contract/compile/audit/budget'],
  ['dialect/semantic-normalize.ts', 'src/packs/anima/dialect/semantic-normalize.ts'],

  // ── packs/anima：knowledge ──────────────────────────────────────────
  ['dialect/anima-catalog.ts', 'src/packs/anima/knowledge/catalog.ts'],
  ['dialect/anima-vector.ts', 'src/packs/anima/knowledge/vector.ts'],
  ['dialect/retrieval-pack.ts', 'src/packs/anima/knowledge/retrieval-pack.ts'],
  ['anima-knowledge/browse.ts', 'src/packs/anima/knowledge/browse.ts'],
  ['anima-knowledge/catalog-build.ts', 'src/packs/anima/knowledge/catalog-build.ts'],
  ['anima-knowledge/relations.ts', 'src/packs/anima/knowledge/relations.ts'],
  ['anima-knowledge/verify.ts', 'src/packs/anima/knowledge/verify.ts'],

  // ── packs/anima：pipeline ───────────────────────────────────────────
  ['compositing/orchestrate.ts', 'src/packs/anima/pipeline/index.ts'],
  ['compositing/compose.ts', 'src/packs/anima/pipeline/fallback.ts'],
  ['compositing/vector-sim.ts', 'src/packs/anima/pipeline/vector-sim.ts'],

  // ── packs/anima：agents（一角色一目录）──────────────────────────────
  ['compositing/writer.ts', 'src/packs/anima/agents/writer/index.ts'],
  ['compositing/auditor.ts', 'src/packs/anima/agents/auditor/index.ts'],
  ['compositing/repair.ts', 'src/packs/anima/agents/repairer/index.ts'],
  ['compositing/enrich.ts', 'src/packs/anima/agents/enrich/index.ts'],
  ['intent/core.ts', 'src/packs/anima/agents/author/core.ts'],
  ['intent/direct-provider.ts', 'src/packs/anima/agents/author/direct-provider.ts'],
  ['intent/personas.ts', 'src/packs/anima/agents/author/personas.ts',
    '混 ANIMA_* 与 H3_PERSONA，待拆'],
  ['intent/index.ts', 'src/packs/anima/agents/author/index.ts'],

  // ── packs/anima：audit 与 rubric ────────────────────────────────────
  ['compositing/audit.ts', 'src/packs/anima/audit/rules.ts'],
  ['compositing/verbatim.ts', 'src/packs/anima/audit/verbatim.ts'],
  ['aesthetics/audit.ts', 'src/packs/anima/audit/aesthetics.ts'],
  ['eval/rubrics/anima.ts', 'src/packs/anima/rubric.ts'],
  ['eval/rubrics/compositing.ts', 'src/packs/anima/audit/compositing-rubric.ts'],

  // ── packs/h3：dialect ──────────────────────────────────────────────
  ['dialect/h3.ts', 'src/packs/h3/dialect/index.ts',
    '待按 §4 拆为 contract/compile/audit/budget'],
  ['directing/ir-schema.ts', 'src/packs/h3/dialect/ir-schema.ts'],
  ['directing/compile.ts', 'src/packs/h3/dialect/compile.ts'],
  ['schema/h3-shots.ts', 'src/packs/h3/dialect/h3-shots.ts'],
  ['schema/scenes.ts', 'src/packs/h3/dialect/scenes.ts'],

  // ── packs/h3：pipeline / agents / audit / knowledge ─────────────────
  ['directing/orchestrate.ts', 'src/packs/h3/pipeline/index.ts'],
  ['directing/prompts.ts', 'src/packs/h3/agents/prompts.ts',
    '§4 要求按角色拆成 h3/agents/<role>/，待拆'],
  ['directing/engineering/emit.ts', 'src/packs/h3/engineering/emit.ts'],
  ['directing/continuity-check.ts', 'src/packs/h3/audit/continuity.ts'],
  ['audit/rules-h3.ts', 'src/packs/h3/audit/rules.ts'],
  ['audit/budget.ts', 'src/packs/h3/audit/budget.ts'],
  ['audit/tokenizer-h3.ts', 'src/packs/h3/knowledge/tokenizer.ts'],
  ['eval/rubrics/h3.ts', 'src/packs/h3/rubric.ts'],
]

/** 不参与映射（迁移后手动删除） */
const EXCLUDED = [
  ['index.ts', 'barrel；删，调用方改指具体模块'],
]

const mapping = {}
const dupes = []
const remarks = []
for (const [src, dst, note] of TABLE) {
  const from = `${P}/${src}`
  if (mapping[from]) dupes.push(from)
  mapping[from] = dst
  if (note) remarks.push({ from, to: dst, note })
}

const byTarget = {}
for (const [from, to] of Object.entries(mapping)) {
  byTarget[to] = (byTarget[to] || []).concat(from)
}
const collisions = Object.entries(byTarget).filter(([, v]) => v.length > 1)

const report = {
  total: Object.keys(mapping).length,
  toKernel: Object.values(mapping).filter((v) => v.startsWith('src/kernel/')).length,
  toAnima: Object.values(mapping).filter((v) => v.startsWith('src/packs/anima/')).length,
  toH3: Object.values(mapping).filter((v) => v.startsWith('src/packs/h3/')).length,
  duplicateSources: dupes,
  targetCollisions: collisions,
  excluded: EXCLUDED,
  deferredSplits: remarks,
}

if (process.argv.includes('--stdout')) {
  console.log(JSON.stringify({ report, mapping }, null, 2))
} else {
  const out = join(dirname(fileURLToPath(import.meta.url)), 'mapping.json')
  writeFileSync(out, JSON.stringify(mapping, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify(report, null, 2))
  console.log(`\nwrote ${out}`)
}

if (dupes.length || collisions.length) process.exitCode = 1
