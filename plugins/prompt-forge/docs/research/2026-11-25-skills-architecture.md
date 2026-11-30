# prompt-forge Skills / 工具三层架构调研与设计

> 日期：2026-11-25
> 性质：只读调研 + 架构设计（本轮**未修改任何 `src/**` 代码**）
> 上游设计：`docs/specs/2026-11-25-model-pack-architecture.md`（下称「Model Pack 设计」，1023 行）
> 调研对象：`src/tools/`（14 个注册工具）、`src/pe-framework/dialect/anima-catalog.ts`、`src/pe-framework/styles/`、`src/pe-framework/anima-knowledge/`、`src/pe-framework/compositing/*`、`src/pe-framework/directing/*`、`src/pe-framework/llm/*`、DSH skill 机制（`dsh-doc` skill + 本仓库 `skills/*/SKILL.md`）
> 目标：回答「角色共享工具/skills 与角色专用工具/skills 分目录」这一硬要求下的**工具三层归属、每模型每角色 skill 清单、目录树、接口、14 工具迁移映射**。

---

## 0. 结论先行（TL;DR）

1. **工具有三层归属，skills 也有三层归属，但强制强度不对称**：tool 是模型之外的 `ToolGuard` 单调拒绝（**硬隔离**），skill-B 是模型之内「不注入就看不见」的 prompt 片段（**软隔离**）。绝不能把两者说成等价（Model Pack 设计 §13.5，L921–L928）。
2. **工具三层**：kernel 级共享工具（`prompt_author`/`prompt_compile`/`prompt_audit`/`prompt_feedback`/`profile_list`/`prompt_expand`/`prompt_reverse` + `style_list`/`style_save` 的**机制**）；pack 级工具（`catalog_*` 四件套 → anima，`minimax_scenario` → h3 语义归属）；角色专用**不注册新工具**，角色级只做 grant 收窄（deny / `onlyRoles`），角色差异全部落在 skill 与 persona。
3. **目录分层**（满足用户硬要求）：共享物放 `src/kernel/tools/` 与 `packs/<id>/agents/_shared/`，专用物放 `packs/<id>/agents/<role>/skills/`。三条可机械校验不变式 I1（共享物路径无角色段）/ I2（专用物路径末段=角色）/ I3（`_` 前缀非角色）直接抄自 Model Pack 设计 §14.2（L944–L958）。
4. **角色 skill 载体 = `.ts` 字符串常量不是 `.md`**：插件 `npm run build` 就是 `tsc`，不复制非 TS 资源；`.md` 放 `src/` 不进 `dist/`（Model Pack 设计 §14.3，L960–L970）。DSH 原生 `SKILL.md`（skill-A）只支持全局/preset 层，**不支持 pack 层与角色层**——teammate 天然可见 preset 层全部 skill，该 seam 缺口如实声明，不假装隔离。
5. **重要张力（必须上报父 agent）**：`directing/prompts.ts` 的 h3 角色 persona 明写「有一个工具：catalog_search，用于验证风格锚点」（L165、L168、L237、L255、L289），而 `catalog_search` 实际是 **anima 词表**（`catalog-search.ts:15-16`），Model Pack 设计 §5.2 却写「anima writer 可查 catalog，h3 writer 不需要」（L376）。二者冲突，本设计给出裁定见 §4.3。

---

## 1. 调研方法

- 逐文件读取 `src/tools/` 14 个工具的 `defineTool(...)` 定义（name / description / parameters / output / execute）与 `src/plugin/index.ts:85-98` 的注册列表。
- 追踪 catalog 工具的实现链 `src/tools/catalog-*.ts` → `src/pe-framework/dialect/anima-catalog.ts`（只读 FTS5、级联匹配、semantic 末位降级、G4 manifest 对账）与 `src/pe-framework/anima-knowledge/relations.ts`（overlay 提案生命周期）。
- 检索子代理工具通路：`src/pe-framework/llm/subagent-tool-runner.ts`（旧 seam：`toolFilter.allow`）、`src/pe-framework/llm/subagent-v2.ts` / `transport.ts`（新 seam：无工具白名单）、`src/pe-framework/llm/subagent-text.ts` / `intent/subagent-provider.ts` / `eval/critic.ts`（`allow: []`）、`src/pe-framework/workflow/guard.ts`（teammate 继承父工具面 → 自指回路风险）。
- 读取 `src/pe-framework/compositing/{orchestrate,writer,auditor,enrich,repair}.ts` 与 `src/pe-framework/directing/{orchestrate,prompts}.ts` 的角色 persona，抽取每角色实际被授予的工具、调用预算、规则/技能正文。
- 通过 `dsh-doc` skill 只读了解 DSH 的 skill/tool 定义方式；其 `references/tool-design.md` 位于 app.asar 内，本会话 `ops_inspect_local_file` 只读访问被 `PATH_RESTRICTED` 拒绝——**未执行任何变更**，相关能力以 Model Pack 设计 §13/§14 的仓库内调研摘要为准。本仓库 `skills/{camera-image,camera-video,camera-multiview}/SKILL.md` 与 `docs/rules-h3-upstream/_snapshot/.../SKILL.md` 的组织方式作为 skill-A 的现实样本；`plugins/` 下无 `SKILL.md`。

---

## 2. 现状盘点

### 2.1 14 个注册工具

注册点：`src/plugin/index.ts:85-98`，14 行 `ctx.tools.register(...)`，全部由 `defineTool`（`@deepseek-ai/dsh-tools`）定义。逐个参数/返回/性质如下（均为只读调研事实）：

| # | 工具 | 定义位置 | 关键参数 | 返回 / 副作用 | 性质 |
|---|---|---|---|---|---|
| 1 | `prompt_author` | `src/tools/prompt-author.ts`（2019 行） | `target/input/script/project/await_user_approval/resume_storyboard/variant/stage/scenario_id/form_fields/rating/style_id/conformity/clarify/blueprint_id/judge_mode/captain/judgeRepair/enrich/outputLang/art_direction` | JSON 字符串形式的 P1 Envelope（含 `generation_id`/`judge`/`debate`/`blueprint_id` 等） | 含 `if(target==='h3')` 分支 + compositing/directing 装配；**重构重点** |
| 2 | `prompt_compile` | `src/tools/prompt-compile.ts` | `target(h3\|anima)/slots/variant/shots/scenario_id/form_fields/output_lang/audit_only/preflight_only` | Envelope `{ok,result?,audit,advisories,next_action}`；h3 budget counter=`estimate` | 确定性编译 + 审计，零 LLM |
| 3 | `prompt_audit` | `src/tools/prompt-audit.ts` | `target/positive/negative/variant/slots/text/stage/duration/shotCount/references` | 纯审计 Envelope；anima `catalog_miss` 在异步边界转 `semantic_fallback` | 零 LLM |
| 4 | `prompt_expand` | `src/tools/prompt-expand.ts` | `text/profile/output_lang/length/extra_prompt/dry_run` | 扩写提示词文本 | resolver/profiles + LLM + model-capabilities sanitize；**模型无关** |
| 5 | `prompt_reverse` | `src/tools/prompt-reverse.ts` | `image_description/profile/output_lang/length/extra_prompt/joy_extra_options/character_name/anima3_enhance/quality_prompt_enabled/quality_prompt_prefix/media_target/dry_run` | 反推提示词 | 收集会话图片附件；resolver；**模型无关** |
| 6 | `minimax_scenario` | `src/tools/minimax-scenario.ts` | `scenario_id/form_fields/output_lang/dry_run/rating` | 官方场景模板/预览 | h3 场景库；`rating` 仅 `safe`（共享错误头 `src/tools/h3-rating-gate.ts`）；探索用，正式出稿走 author/compile |
| 7 | `profile_list` | `src/tools/profile-list.ts` | `action(list/search/get/save/delete/enable/sort/export/import/validate_import)/kind/query/target/id/profile/enabled/ids` | profile CRUD 结果 | 内置+自定义 profile 与 overrides；`save` 强制 `builtin:false` |
| 8 | `catalog_search` | `src/tools/catalog-search.ts:12-75` | `tag/mode(auto\|exact)/limit(1-20)` | JSON 字符串 `{hits[{candidate,score?,text_source?,...}],advisories?,manifest,overlay}` | 纯查询零 LLM；Anima 词表 |
| 9 | `catalog_artist_add` | `src/tools/catalog-artist-add.ts` | `name/evidence(必填非空)/confidence/model` | `{ok,created,name,name_normalized,confidence,evidence_count,registry_size}` | overlay `artist_registry` UPSERT，源 `tags.sqlite` 零改动 |
| 10 | `catalog_build` | `src/tools/catalog-build.ts` | `source/output`（默认 resolveKnowledgePath 推导） | 重建结果；错误码 `input_file_missing`/`argument_error`/`catalog_build_failed` | 临时文件→FTS5→VACUUM→原子替换；就地重建才写 manifest |
| 11 | `catalog_relations` | `src/tools/catalog-relations.ts` | `action(submit/list/accept/reject/status)` | 提案生命周期结果 | 端点存在性由 `classifyTag` 判；`cooccurrence` 拒收 |
| 12 | `prompt_feedback` | `src/tools/prompt-feedback.ts` | `action(record/list/get/stats)/generation_id/rating(1-5)/tags/notes/actual_output_path/target/min_rating/max_rating/limit` | UPSERT/列表/统计 | `data/runtime/feedback.sqlite`（node:sqlite），generations 90 天懒清理、feedback 永久，孤儿行 `orphaned:true` |
| 13 | `style_list` | `src/tools/style-list.ts` | `category/rating(上限)/applies_to(anima\|h3\|sd)/query` | `[{id,name,category,rating,artistCount,negativeCount,source}]` | 82 条 v2 预设，零 LLM 只读 |
| 14 | `style_save` | `src/tools/style-save.ts` | `preset(StylePresetV2)` | 保存结果 | `id` 白名单 `^[a-z0-9_]+$`、冲突拒 `style_preset_id_conflict`、tmp+rename 原子写 `assets/style-presets/<id>.json`；写入后当前进程缓存不可见，重启才可见；不碰 git |

> 注：`src/tools/h3-rating-gate.ts` 是 h3 rating gate 的共享错误常量/工具函数，**不是注册工具**（不在 `src/plugin/index.ts:85-98` 的 14 行内）。

### 2.2 catalog 知识访问器（anima 专属证据链）

`catalog_search`（`catalog-search.ts:34-70`）调用 `searchCatalogWithMeta(tag, {mode,limit})`，其实现在 `src/pe-framework/dialect/anima-catalog.ts`：

- `node:sqlite` 只读直读 FTS5 索引（约 1.39M 行），**不是**通用向量库。
- 级联顺序：`canonical → alias → artistRegistry → fuzzy`（auto）；**auto 且前级全空时**才追加 `semantic` 向量层（`anima-vector.ts`，e5-small，故障降级为空）；`exact` 模式无 fuzzy、无 semantic。
- `catalog-search.ts:47-54` 显式透传 `score`/`text_source`，`candidate` 标记只认 `match_type === 'fuzzy'`；`catalog-search.ts:55-60` 对 `usage_count < 1000` 的 fuzzy 命中出 `fuzzy_below_threshold` advisory。
- G4：`manifest` mtime 对账 + 重开（`catalog-search.ts:64` 回传 `lastManifestCheck()`）；overlay 状态回传（`overlay.status`，`catalog-search.ts:65-70`），overlay 来自 `src/pe-framework/anima-knowledge/relations.ts`。

**结论**：catalog 是 Anima tag 词表 + overlay，**语义上不属于 h3**。

### 2.3 子代理工具授权现状（toolFilter / ToolGrant 的旧 seam）

| 位置 | 事实 | 证据 |
|---|---|---|
| `src/pe-framework/llm/subagent-tool-runner.ts:20,30,52-57` | `PIPELINE_TOOL_ALLOW = ['catalog_search']`；通过 `ctx.subagents.start('spawn', {toolFilter:{allow:[...]}})` 开放；writer/auditor/repairer 三 LLM 均用此 runner | L3-8 注释、L19-20、L52-58 |
| 同上 L7-8 | 降级语义：子代理不可用时 writer 未验证 tag 由机审 `fabricated_tag` 兜底，auditor 语义审计降级（advisory 留痕） | L7-8 |
| `src/pe-framework/llm/subagent-text.ts:56`、`intent/subagent-provider.ts:116`、`eval/critic.ts:603` | 三处 `toolFilter:{allow:[]}`：intent（蓝图意图）、subagent-text、critic 审计/评审**零工具** | 各文件对应行 |
| `src/pe-framework/llm/subagent-v2.ts:8-19`、`transport.ts:135-137` | 新 seam `startActivation(spec)` **没有工具白名单**；teammate 工具集由自己的 composition/preset 决定；要 catalog 证据改为在 prompt 里注入确定性检索结果 | 同上 |
| `src/pe-framework/workflow/guard.ts` | teammate 继承父工具面 → 可见 `prompt_author`，形成自指回路风险；靠 `ownerAgentId !== callerAgentId` 判嵌套并拒绝（WeakMap scope） | guard.ts 内嵌逻辑 |
| `resolveTransport`（`transport.ts:155-165`） | 唯一 team 路径；无 per-role composition hook | L155-165 |

**结论**：现状的「工具授权」只是 prompt 里的一句「你有一个工具 X」+ 旧 seam 的 `toolFilter.allow`，**没有强制点**；新 seam 连白名单都没有。这正是 Model Pack 设计 §13 要引入 `ToolGrant` + `ToolGuard` 的原因（L847–L854、L921–L928）。

### 2.4 DSH skill 机制（skill-A 现实样本）

- 本仓库 `skills/camera-image/SKILL.md`、`camera-video/SKILL.md`、`camera-multiview/SKILL.md`：frontmatter 有 `name`/`description`/`whenToUse`；正文有「When to call / Do not call / First principle」段落。另有 `docs/rules-h3-upstream/_snapshot/2026-11-22-first-baseline/SKILL.md`。
- `plugins/` 下**没有** `SKILL.md`。DSH skill 注册发生在 preset mount，作用域只有全局/preset 层。
- `dsh-doc` 只读加载成功；`references/tool-design.md` 在 app.asar 内，`ops_inspect_local_file` 被 `PATH_RESTRICTED` 拒绝（只读了解，未做变更）。
- Token 成本实测（Model Pack 设计 §14.4，L972–L980）：三个 `camera-*` 的 SKILL.md 合计 **50,595 字节 ≈ 15K tokens**；因此默认 `inject:'lazy'`，`summary` 上限 200 字符。

### 2.5 上游设计的关键裁定（作为本设计的约束）

- §2 分界：kernel 无 target 分支；pack 间无横向依赖；共享语法积木（`kernel/steps`）不共享控制流（L99–L124）。
- §3 目标树：kernel 与 packs 目录骨架；角色一目录（`index/persona/rules/grants/skill.ts`）（L128–L216、L385–L396）。
- §3.1 大 catalog sqlite 留在 preset 层 `<preset>/assets/knowledge/anima-prompt-v1/`，由 `resolveKnowledgePath` 三级解析；pack knowledge 是逻辑指针（L224 起）。
- §5.2 `AgentRole` 含 `tools?: ToolGrant[]`、`skills?: SkillGrant[]`、`budget?`（L364–L382）。
- §7 共享判定表：控制流/persona/schema/rubric/knowledge 进 pack；transport/信封/safety/critic/captain/styles 机制进 kernel（L632–L653）。
- §8 工具薄壳：14 工具的目标委派（L659–L701）。
- §13 授权模型：`GrantScope = 'global'|'pack'|'role'`，`ToolGrant`/`SkillGrant` 接口，`resolveRoleGrants` 并集 + deny 优先，role 不得越权引入新工具（L843–L919）。
- §14 skills 分层与三条不变式 I1/I2/I3，`.ts` 载体决策，lazy 注入（L932–L980）。

---

## 3. 工具三层归属设计

### 3.1 判据（沿用 §13.2 的三层声明表，L858–L862）

| 层 | 判据 | 声明位置 | 物理位置 |
|---|---|---|---|
| **global**（kernel 共享） | 换模型**且**换角色都不改 | `src/kernel/grants/` | `src/kernel/tools/` + `src/tools/` 薄壳 |
| **pack** | 换模型要改，换角色不改 | `packs/<id>/agents/_shared/grants.ts` | `packs/<id>/tools/`（工具实现）+ `packs/<id>/agents/_shared/skills/`（共享 skill） |
| **role** | 换角色要改 | `packs/<id>/agents/<role>/grants.ts` | `packs/<id>/agents/<role>/skills/`（专用 skill） |

关键裁决：**角色层不注册新工具**。角色差异通过「继承 + `denyTools` 收窄 + `onlyRoles` 锁定 + skill 注入」表达（§13.4，L911–L919）。这样工具面稳定、可枚举、可 `ToolGuard` 硬拦截；角色多样性全部由软性的 skill/persona 承载。

### 3.2 kernel 级共享工具（所有模型角色可用）

| 工具 | 归 kernel 的理由 | 迁移后的实现位置 |
|---|---|---|
| `prompt_author` | 唯一入口薄壳：kernel 预检（rating/boundaries）→ `registry.get(target)` → `pack.run(...)` → 统一信封；**无 target 分支**（§8.1，L661–L689） | `src/tools/prompt-author.ts`（薄壳）+ `src/kernel/envelope/` |
| `prompt_compile` / `prompt_audit` | 委派 `pack.dialect` + `kernel/stage/runStage`；审计骨架与信封统一（§8.2，L695） | `src/tools/*` 薄壳 + `src/kernel/stage/` |
| `prompt_feedback` | `kernel/store/feedback-store`，模型无关（§8.2，L698） | `src/kernel/store/` |
| `profile_list` / `prompt_expand` / `prompt_reverse` | resolver/profiles，模型无关（§8.2，L699–L701） | `src/kernel/resolver/`（profiles） |
| `style_list` | **机制**归 kernel（`kernel/styles/`）；预设族数据归各 pack（§7，L645；§8.2，L697） | `src/kernel/styles/` + `packs/<id>/styles/` |
| `style_save` | 同上，落盘机制归 kernel，白名单/冲突检查属数据结构层 | `src/kernel/styles/` |

### 3.3 pack 级工具（模型专属）

| 工具 | 归属 pack | 理由 | 目标位置 |
|---|---|---|---|
| `catalog_search` / `catalog_build` / `catalog_relations` / `catalog_artist_add` | **anima** | 操作 Anima FTS5 词表 + overlay（`anima-catalog.ts`、`anima-knowledge/relations.ts`），对 h3 无语义（§8.2，L696；§7 knowledge 进 pack，L650） | `packs/anima/tools/catalog-*.ts` + `packs/anima/knowledge/` |
| `minimax_scenario` | **h3（语义归属）** | h3 官方场景库（`src/tools/minimax-scenario.ts`，rating 仅 safe，共享 `h3-rating-gate.ts`）；但**工具面保持中立**（§8.2，L700）——薄壳留 kernel，场景数据/表单 schema 归 `packs/h3/` | 薄壳 `src/tools/`，数据 `packs/h3/scenarios/` |
| `style_list` / `style_save` 的预设族 | anima / h3 / sd 各自 | 82 条预设 `applies_to` 已标归属（§12.3，L823–L825） | `packs/<id>/styles/`（数据）/ `assets/packs/<id>/` |

### 3.4 角色专用 skill（不产生专用工具）

角色专用只放 **skill-B 片段 + persona + rules + grants**，不放可执行工具：

- anima：`author` / `enrich` / `writer` / `auditor` / `repairer`
- h3：`script-analyst` / `beat-director` / `writer` / `continuity-auditor` / `repairer`

每个角色目录：`packs/<id>/agents/<role>/{index,persona,rules,grants,skill}.ts`（Model Pack 设计 L388–L394）。共享片段放 `packs/<id>/agents/_shared/skill.ts`（I3：`_` 前缀非角色）。

### 3.5 硬隔离 vs 软隔离（不能宣称等价）

| | 载体 | 强制点 | 强度 |
|---|---|---|---|
| **tool** | `ToolGrant` + `ToolGuard` | 模型之外，`ToolGuard` 单调拒绝，deny 不可翻案 | **硬隔离** |
| **skill-B** | `SkillGrant` + prompt 注入 | 模型之内，不注入就看不见；同一 skill 可能被模型复述 | **软隔离** |
| **skill-A** | DSH 原生 `SKILL.md` | preset mount 注册；teammate 继承 preset 层全部 skill | **无角色层 seam**（缺口） |

skill-A 缺口的处理立场（§14.1，L942）：**声明 + 校验 + 报告缺口**；真需要「角色看不见 `camera-*`」时，正确做法是**不用 teammate 形态**，而不是在 prompt 里写「别看」。本设计不改变这一立场。

---

## 4. 每个 pack 每个角色的 skill 清单与理由

> 说明：下面每个 skill 都是 `packs/<id>/agents/<role>/skill.ts` 导出的 TS 字符串常量（§14.3）。`inject` 默认 `lazy`；标注 `always` 的仅输出纪律/长度上限这类极短高频硬约束（§14.4，L976–L980）。

### 4.1 anima pack（Model Pack 设计 §6.1 / §6.4 的控制流与特有语义）

| 角色 | 对应现状 | skill 清单 | 理由（代码证据） |
|---|---|---|---|
| **author** | 入口/蓝图意图（intent 子代理 + orchestrate） | `S-author-intent-blueprint.ts`（BlueprintV1 形 + expectedMedia 守卫）、`S-author-rating-gate.ts`（rating/boundary 预检声明）、`S-author-abort.ts`（两阶段确认与 resume_storyboard 语义） | 入口阶段必须零工具：`intent/subagent-provider.ts:116` `toolFilter:{allow:[]}`；蓝图与注入事实见 compositing/orchestrate.ts:3-4、AGENTS.md M5 段 |
| **enrich** | S2 `pm-enrich`（compositing/enrich.ts） | `S-enrich-aesthetics-only.ts`（只补美学、patch 白名单、不得改语义）、`S-enrich-no-tools.ts`（always：不得调用任何工具） | `compositing/enrich.ts:12-29` persona 明写「不得调用任何工具」；失败降级 `enrich_skipped`（orchestrate.ts） |
| **writer** | S3 `pm-writer`（compositing/writer.ts） | `S-writer-tag-rules.ts`（T1–T7 tag 规则 + verbatim 覆盖）、`S-writer-nl-contract.ts`（NL N2–N5 + negative 契约）、`S-writer-tag-order.ts`（T3 顺序：人数→身份→artist→外观→动作→表情→景别→场景→氛围）、`S-writer-catalog-protocol.ts`（≤20 次 `catalog_search`，只取 canonical/alias） | `writer.ts:13-47`；工具 `PIPELINE_TOOL_ALLOW=['catalog_search']`（subagent-tool-runner.ts:20）；未验证 tag 由机审 `fabricated_tag` 兜底（L7-8） |
| **auditor** | S4 `pm-auditor`（compositing/auditor.ts） | `S-auditor-af-checklist.ts`（A–F 审计清单）、`S-auditor-severity.ts`（blocker/major/minor 标定）、`S-auditor-readonly.ts`（always：只判不改）、`S-auditor-catalog-protocol.ts`（≤12 次 `catalog_search`） | `auditor.ts:12-57`；与机器门并行（orchestrate.ts:23-30），子代理不可用时降级 advisory |
| **repairer** | S5 `pm-repairer`（compositing/repair.ts） | `S-repairer-r1-r5.ts`（R1–R5 最小改动、蓝图冻结、宁缺毋滥）、`S-repairer-catalog-protocol.ts`（≤15 次 `catalog_search`，只认证 canonical/alias）、`S-repairer-selfcheck.ts`（tag 20–40、无重复、T3 顺序、NL 2–4 句） | `repair.ts:11-33`（R1–R5 与预算见 L15–L26）；输出契约与 writer 完全一致（L66–L69） |

### 4.2 h3 pack（Model Pack 设计 §6.2 / §6.3 的控制流与特有语义）

| 角色 | 对应现状 | skill 清单 | 理由（代码证据） |
|---|---|---|---|
| **script-analyst** | S1（`directing/prompts.ts` 的 SCRIPT_ANALYST_PERSONA） | `S-analyst-dialogue-fidelity.ts`（台词逐字保真）、`S-analyst-script-ir.ts`（ScriptIR 字段契约）、`S-analyst-no-tools.ts`（always：不调用任何工具） | `directing/prompts.ts:13-29`；S1 fail-fast（orchestrate.ts:25-33） |
| **beat-director** | S2（BEAT_DIRECTOR_PERSONA，可 `await_user_approval`） | `S-beat-dual-anchor.ts`（双锚点 + 轴线 + 叙事温度）、`S-beat-lifelines.ts`（八条生命通道 + 四种生镜形态）、`S-beat-unit-meta.ts`（unit/meta/sound_events + 道具三态 + stage 路由）、`S-beat-anchor-protocol.ts`（≤8 次工具调用验证风格锚点） | `directing/prompts.ts:67-73`；`await_user_approval` 语义见 orchestrate.ts:25-33 |
| **writer** | S3 `pm-shot-writer`（SHOT_WRITER_PERSONA） | `S-writer-dialogue.ts`（官方 `<d>` 对白契约：稳定 speaker ID、语气在 `<d>` 外、画外音/跨切/片尾截断）、`S-writer-camera-3d.ts`（运镜三维语法：type × amplitude × speed，禁标签堆叠）、`S-writer-pulse-7.ts`（镜头脉冲七段式）、`S-writer-performance.ts`（表演肌理链 + 生成前检查门）、`S-writer-anchor-protocol.ts`（≤6 次工具调用验证画风/音效锚点） | `directing/prompts.ts:163-192`；单镜失败不阻塞（orchestrate.ts 内 S3 语义） |
| **continuity-auditor** | S4（CONTINUITY_AUDITOR_PERSONA，每镜必跑） | `S-auditor-qc-8.ts`（QC 八维矩阵 Story/Identity/Location/Blocking/Interaction/Dialogue/Text/Rhythm）、`S-auditor-p012.ts`（P0/P1/P2 severity 对齐 + verdict 契约）、`S-auditor-readonly.ts`（always：只判不改）、`S-auditor-anchor-protocol.ts`（≤10 次工具调用核对锚点） | `directing/prompts.ts:236-257`；与机器门并行且每镜必跑（orchestrate.ts） |
| **repairer** | S5（REPAIRER_PERSONA） | `S-repairer-routing.ts`（最小返工四级路由：剪辑可解→单镜补拍→小节重做→整场重设计）、`S-repairer-performance.ts`（保护表演，好表演是稀缺资产）、`S-repairer-anchor-protocol.ts`（≤2 轮、`REPAIRABLE_KEYS` 冻结蓝图键、`SHOTS_PER_REPAIR=2`） | `directing/prompts.ts:288-300`；修复轮约束见 orchestrate.ts:61-80 |

### 4.3 张力裁定：h3 角色的 `catalog_search`

**事实冲突**：

- `directing/prompts.ts:165,168,237,255,289` 明写 h3 角色「有一个工具：catalog_search（tag 字典查询），用于验证风格锚点/核对 tag」并给预算（beat-director ≤8、shot-writer ≤6、auditor ≤10）。
- `catalog-search.ts:15-16` 描述为「Anima tag-catalog 证据查询」，数据来自 `anima-catalog.ts` 的 Anima FTS5 词表。
- Model Pack 设计 §5.2（L376）注释写「anima writer 可查 catalog，h3 writer 不需要」。

**裁定（建议父 agent 采纳）**：

1. **不新增 `h3_catalog_search` 之类的专用工具**。h3 的「查字典」在当前实现里是用于验证**风格锚点/画风 tag**，并不是真的查 Anima 词表；把 h3 角色对 `catalog_search` 的 grant **沿工具面保留但标注 pack 归属为 anima**，在 `onlyRoles` 中不授予 h3，改由 `packs/h3/agents/_shared/skills/S-h3-anchor-validation.ts` 提供**确定性注入的锚点校验**（新 seam `startActivation` 无工具白名单，检索结果注入 prompt，见 §2.3）。
2. 若近期必须保持行为等价（不引入回归），过渡期允许 h3 角色通过 `pack` 级 grant 调用 `catalog_search`，但必须：① `reason` 写明「h3 风格锚点验证（历史行为）」；② 一旦 `packs/h3/knowledge/` 有自己的锚点索引即收回 grant。**本文件不修改任何代码，仅记录裁定。**

---

## 5. 目录结构设计（完整目录树）

> 满足用户硬要求：**角色共享工具/skills 与角色专用工具/skills 分目录**；共享物无角色段（I1），专用物末段=角色（I2），下划线前缀非角色（I3）。

```text
plugins/prompt-forge/src/
├── kernel/                                    # ★ kernel 级：无 target 分支，只有机械
│   ├── llm/                                   #   transport（team-only）+ 三环路由
│   ├── workflow/                              #   runRole / 重试 / 改名 / trace
│   ├── steps/                                 #   buildTaskText / retryParse / parallel / fanOut（共享语法积木）
│   ├── stage/                                 #   runStage
│   ├── envelope/                              #   信封骨架 + next_action + targetSlotHint
│   ├── grants/                                #   ★ 授权类型与解析
│   │   ├── types.ts                           #     GrantScope / ToolGrant / SkillGrant / SkillDef / ToolDef / RoleGrants
│   │   ├── resolve.ts                         #     resolveRoleGrants（并集 + deny 优先）
│   │   ├── validate.ts                        #     加载期 I1/I2/I3 + 收窄方向校验（fail-fast）
│   │   └── enforce.ts                         #     ToolGuard（硬隔离）+ skill 注入器（软隔离）
│   ├── safety/                                #   rating / boundary 预检（0 token）
│   ├── store/                                 #   blueprint repo / feedback store
│   ├── styles/                                #   StylePresetV2 schema + registry 机制
│   ├── resources/                             #   resolveKnowledgePath 三级解析
│   ├── resolver/                              #   profiles / minimax 场景通用解析面
│   └── tools/                                 #   ★ kernel 级共享工具实现（所有模型角色可用）
│       ├── prompt-author-shell.ts             #     薄壳：预检 → pack.run → 统一信封
│       ├── compile-audit.ts                   #     prompt_compile / prompt_audit 共用骨架
│       ├── feedback.ts                        #     prompt_feedback
│       └── profile-expand-reverse.ts          #     profile_list / prompt_expand / prompt_reverse
│
├── tools/                                     # DSH 注册薄壳（defineTool，保留对外工具名）
│   ├── prompt-author.ts  prompt-compile.ts  prompt-audit.ts
│   ├── prompt-expand.ts  prompt-reverse.ts  minimax-scenario.ts
│   ├── profile-list.ts   prompt-feedback.ts
│   ├── style-list.ts     style-save.ts
│   └── catalog-search.ts catalog-build.ts catalog-relations.ts catalog-artist-add.ts
│       # ※ 薄壳只做参数归一 + 委派；catalog_* 委派到 packs/anima/tools/
│
├── packs/
│   ├── anima/
│   │   ├── dialect/                           #   projectToAnima / compileAnima / auditAnima
│   │   ├── pipeline/                          #   ★ 控制流（S1→S5）
│   │   ├── knowledge/                         #   ★ pack 级知识访问器（anima-catalog 逻辑指针）
│   │   ├── audit/                             #   零 LLM 审计规则（查词表）
│   │   ├── rubric.ts                          #   判据：怎么算不合格
│   │   ├── styles/                            #   anima 适用风格预设族（数据）
│   │   ├── docs/
│   │   ├── tools/                             #   ★ pack 级工具实现（仅 anima 角色可用）
│   │   │   ├── catalog-search.ts
│   │   │   ├── catalog-build.ts
│   │   │   ├── catalog-relations.ts
│   │   │   └── catalog-artist-add.ts
│   │   └── agents/
│   │       ├── _shared/                       #   ★★ 角色共享（无角色段，I3）
│   │       │   ├── persona-base.ts
│   │       │   ├── rules-common.ts
│   │       │   ├── grants.ts                  #     pack 级 ToolGrant/SkillGrant 声明
│   │       │   ├── skill.ts                   #     pack 共享 skill 片段（ts 字符串常量）
│   │       │   └── skills/                    #     （可选）多片段目录：文件名不含 RoleId
│   │       │       ├── S-catalog-lookup-contract.ts   # ≤N 次查询 / 只认 canonical+alias
│   │       │       └── S-tag-order.ts                 # T3 顺序（writer/repairer 共用）
│   │       ├── author/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/                    #   ★★ 角色专用 skill（末段=角色，I2）
│   │       │       ├── S-author-intent-blueprint.ts
│   │       │       ├── S-author-rating-gate.ts
│   │       │       └── S-author-abort.ts
│   │       ├── enrich/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/
│   │       │       ├── S-enrich-aesthetics-only.ts
│   │       │       └── S-enrich-no-tools.ts
│   │       ├── writer/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/
│   │       │       ├── S-writer-tag-rules.ts
│   │       │       ├── S-writer-nl-contract.ts
│   │       │       ├── S-writer-tag-order.ts
│   │       │       └── S-writer-catalog-protocol.ts
│   │       ├── auditor/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/
│   │       │       ├── S-auditor-af-checklist.ts
│   │       │       ├── S-auditor-severity.ts
│   │       │       ├── S-auditor-readonly.ts
│   │       │       └── S-auditor-catalog-protocol.ts
│   │       └── repairer/
│   │           ├── index.ts  persona.ts  rules.ts  grants.ts
│   │           └── skills/
│   │               ├── S-repairer-r1-r5.ts
│   │               ├── S-repairer-catalog-protocol.ts
│   │               └── S-repairer-selfcheck.ts
│   │
│   ├── h3/
│   │   ├── dialect/  pipeline/  knowledge/  audit/  rubric.ts
│   │   ├── styles/   scenarios/               #   minimax_scenario 的表单/场景数据
│   │   ├── docs/
│   │   ├── tools/                             #   ★ pack 级工具（当前可为空；锚点校验走 skill）
│   │   └── agents/
│   │       ├── _shared/
│   │       │   ├── persona-base.ts  rules-common.ts  grants.ts  skill.ts
│   │       │   └── skills/
│   │       │       └── S-h3-anchor-validation.ts   #   风格锚点校验（替代 catalog 查词表）
│   │       ├── script-analyst/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/
│   │       │       ├── S-analyst-dialogue-fidelity.ts
│   │       │       ├── S-analyst-script-ir.ts
│   │       │       └── S-analyst-no-tools.ts
│   │       ├── beat-director/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/
│   │       │       ├── S-beat-dual-anchor.ts  S-beat-lifelines.ts
│   │       │       ├── S-beat-unit-meta.ts    S-beat-anchor-protocol.ts
│   │       ├── writer/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/
│   │       │       ├── S-writer-dialogue.ts   S-writer-camera-3d.ts
│   │       │       ├── S-writer-pulse-7.ts    S-writer-performance.ts
│   │       │       └── S-writer-anchor-protocol.ts
│   │       ├── continuity-auditor/
│   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
│   │       │   └── skills/
│   │       │       ├── S-auditor-qc-8.ts  S-auditor-p012.ts
│   │       │       ├── S-auditor-readonly.ts  S-auditor-anchor-protocol.ts
│   │       └── repairer/
│   │           ├── index.ts  persona.ts  rules.ts  grants.ts
│   │           └── skills/
│   │               ├── S-repairer-routing.ts  S-repairer-performance.ts
│   │               └── S-repairer-anchor-protocol.ts
│   │
│   └── _template/                             #   ★ 新包模板（下划线非角色，I3）
│       ├── tools/  agents/_shared/  agents/<role>/skills/
│       └── README.md
│
├── skills/                                    # skill-A：DSH 原生（全局/preset 层，无角色 seam）
│   ├── camera-image/SKILL.md
│   ├── camera-video/SKILL.md
│   └── camera-multiview/SKILL.md
│
assets/
├── packs/anima/                               # 大 catalog sqlite 仍在 preset 层：
│   └── knowledge/anima-prompt-v1/             #   <preset>/assets/knowledge/anima-prompt-v1/（§3.1）
├── packs/h3/
└── shared/
```

**目录树要点**：

- `src/kernel/tools/` 与 `packs/<id>/tools/` 分开 → 共享工具 vs pack 工具**物理分目录**。
- `packs/<id>/agents/_shared/skills/` 与 `packs/<id>/agents/<role>/skills/` 分开 → 角色共享 skill vs 角色专用 skill**物理分目录**。
- `src/tools/` 保留全部 DSH 对外工具名（薄壳），内部只委派；catalog_* 薄壳指向 `packs/anima/tools/`。
- 每个角色目录里 `persona/rules/grants/skills` 同生共死；删角色即删目录，无孤儿 skill（§5.2 L396）。

---

## 6. 接口定义

### 6.1 与 §13 对齐的基础类型（`src/kernel/grants/types.ts`）

```ts
export type GrantScope = 'global' | 'pack' | 'role';

/** §13.2 ToolGrant：工具授权声明（不定义工具本身，只声明谁能用） */
export interface ToolGrant {
  readonly tool: string;                 // 与 ctx.tools.register 的名字逐字相同
  readonly scope: GrantScope;
  readonly declaredBy?: string;          // 'pack' → pack id；'role' → `${packId}/${roleId}`
  readonly onlyRoles?: readonly string[];// 收窄：只对特定角色开放
  readonly reason: string;               // 必填，防“抄一行 grant 不知道为什么需要”
}

/** §13.2 SkillGrant：技能授权/注入声明 */
export interface SkillGrant {
  readonly kind: 'pack-skill' | 'dsh-skill';
  readonly ref: string;                 // pack-skill → 相对 pack 根路径；dsh-skill → SKILL.md 的 name
  readonly scope: GrantScope;
  readonly declaredBy?: string;
  readonly onlyRoles?: readonly string[];
  readonly inject?: 'always' | 'lazy';  // 默认 lazy（token 成本）
  readonly summary?: string;            // lazy 时进 prompt，≤200 字符
  readonly reason: string;
}

/** §13.3 解析结果 */
export interface RoleGrants {
  tools: ToolGrant[];
  denyTools: readonly string[];
  skills: SkillGrant[];
  trace: Array<{ kind: 'allow'|'deny'; scope: GrantScope; ref: string }>;
}

export function resolveRoleGrants(input: {
  pack: string; role: string;
  global: GrantDeclaration; packDecl: GrantDeclaration; roleDecl: GrantDeclaration;
}): RoleGrants;
```

### 6.2 ToolDef / SkillDef（本次调研建议新增，承载 name/description/inputSchema/handler/budget/授权范围）

> 说明：§13 的 `ToolGrant`/`SkillGrant` 是**授权声明**（谁能用），不足以描述**工具/技能本体**。下面两个接口补齐本体定义，字段与 §13 正交，不冲突；`budget` 用于把 persona 里散落的「≤N 次」变成机器可校验的数字。

```ts
/** 工具本体定义（kernel/tools 与 packs/<id>/tools 共用） */
export interface ToolDef {
  readonly name: string;                       // 对外工具名，与 defineTool.name 一致
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;      // 与 defineTool.parameters 对齐
  readonly handler: (args: unknown, ctx: ToolExecContext) => Promise<ToolResult>;
  readonly budget?: { maxCallsPerRole?: number; timeoutMs?: number };
  readonly scope: GrantScope;                  // 授权范围（global | pack）
  readonly declaredBy?: string;                // pack 级填 pack id
  readonly reason: string;
}

/** 技能本体定义（skill-B 片段；.ts 字符串常量，编译进 dist） */
export interface SkillDef {
  readonly name: string;                       // 例 'S-writer-tag-rules'
  readonly description: string;
  readonly inputSchema?: JsonSchemaObject;     // skill 通常无可执行入参；预留给参数化片段
  readonly handler: SkillFragmentHandler;      // 返回 prompt 片段文本（纯函数，零 IO）
  readonly text: string;                       // 主体字符串常量（tsc 进 dist）
  readonly budget?: { maxTokens?: number; maxCalls?: number }; // 对应 persona 的 ≤N 次预算
  readonly scope: GrantScope;                  // global | pack | role
  readonly declaredBy?: string;                // role 级填 `${packId}/${roleId}`
  readonly onlyRoles?: readonly string[];
  readonly inject: 'always' | 'lazy';          // 默认 lazy
  readonly summary?: string;                   // ≤200 字符，lazy 时进 prompt
  readonly reason: string;
}

type SkillFragmentHandler = (ctx: {
  role: string; pack: string; knowledge?: KnowledgeAccessor;
}) => string;                                  // 注入到 <rules>/<task_persona> 槽位的正文
```

### 6.3 AgentRole（§5.2，L364–L382，保持兼容）

```ts
export type AgentRole = {
  id: RoleId
  name: string                       // teammateName 加 pm- 前缀并去重
  persona: string                    // 系统提示词正文，模型专属
  outputSchema: SchemaRef
  blocks(ctx: RoleContext): DataBlock[]
  rules: string[]
  tools?: ToolGrant[]                // ★ 工具授权（角色层只能收窄）
  skills?: SkillGrant[]              // ★ 角色专用 skill 授权
  budget?: RoleBudget                // token 预算与注意力排布
}
```

### 6.4 不变式校验（写成单测，§14.2 L948–L956）

```ts
// validate.ts —— 加载期 fail-fast
// I1 共享物无角色段：scope ∈ {global,pack} ⇒ path 不含任何 RoleId 段
// I2 专用物必含角色段：scope === 'role' ⇒ path 含与 grant.role 相同的最后语义段
// I3 下划线前缀非角色：以 '_' 开头的段（_shared/_template）永不解析为 RoleId
// §13.4：roleDecl 不得引入 global/pack 未声明的工具，只能继承 / denyTools / onlyRoles
```

---

## 7. 现有 14 个工具的迁移映射

| 现有工具（`src/tools/`） | 三层归属 | 迁移目标 | 薄壳/委派说明 | 证据 |
|---|---|---|---|---|
| `prompt_author` | kernel 共享 | `src/tools/prompt-author.ts`（薄壳）+ `kernel/envelope` + `packs/<id>/pipeline` | 删 `if(target==='h3')`，改 `registry.get(target)` → `pack.run()` → 统一信封 | §8.1 L661–L689 |
| `prompt_compile` | kernel 共享 | 薄壳 + `kernel/stage/runStage` + `pack.dialect` | 委派，不含模型规则 | §8.2 L695 |
| `prompt_audit` | kernel 共享 | 薄壳 + `kernel/stage` + `pack.audit` | 零 LLM 规则进 pack（anima 查词表 / h3 查连续性） | §7 L649、§8.2 L695 |
| `prompt_feedback` | kernel 共享 | `kernel/store/feedback-store` | 存储模型无关 | §8.2 L698 |
| `profile_list` | kernel 共享 | `kernel/resolver/profiles` | 模型无关 | §8.2 L699 |
| `prompt_expand` | kernel 共享 | `kernel/resolver/profiles` | 模型无关 | §8.2 L701 |
| `prompt_reverse` | kernel 共享 | `kernel/resolver/profiles` | 模型无关 | §8.2 L701 |
| `style_list` | kernel 机制 + pack 数据 | `kernel/styles` + `packs/<id>/styles` | 机制共享、预设族按 `applies_to` 分流 | §7 L645、§8.2 L697 |
| `style_save` | kernel 机制 + pack 数据 | 同上 | 数据结构/白名单在 kernel，资产按 pack | §12.3 L823–L825 |
| `catalog_search` | **pack（anima）** | `packs/anima/tools/catalog-search.ts` + `packs/anima/knowledge` | 薄壳委派；anima-catalog 本体随迁；级联/semantic/overlay 逻辑不拆 | §8.2 L696、§7 L650 |
| `catalog_build` | **pack（anima）** | `packs/anima/tools/catalog-build.ts` | 大 sqlite 仍在 preset 层，pack 内是逻辑指针 | §3.1、§8.2 L696 |
| `catalog_relations` | **pack（anima）** | `packs/anima/tools/catalog-relations.ts` | overlay 提案生命周期随 anima-knowledge | §8.2 L696 |
| `catalog_artist_add` | **pack（anima）** | `packs/anima/tools/catalog-artist-add.ts` | 同上 | §8.2 L696 |
| `minimax_scenario` | pack 语义（h3）+ 中立薄壳 | 薄壳留 `src/tools/`；场景数据/表单 schema → `packs/h3/scenarios/` | 工具面保持中立，rating gate 沿用 `h3-rating-gate.ts` | §8.2 L700 |

> 非注册文件 `src/tools/h3-rating-gate.ts`：作为 h3 rating 常量/工具函数随 `packs/h3/` 迁移（或保留 kernel/safety 共享错误头），不新增对外工具。

---

## 8. 校验、风险与缺口

### 8.1 可机械校验的不变式

- I1/I2/I3（§14.2）：路径形状 ↔ 作用域单射；写成 `src/kernel/grants/validate.ts` 的单测。
- §13.4 收窄方向：role grant 只能收窄，越权 fail-fast。
- 预算对齐：persona 里的「≤20/≤12/≤15/≤8/≤6/≤10 次」写入 `SkillDef.budget.maxCalls`，避免 prompt 与机器校验漂移。

### 8.2 风险与如实声明

1. **skill-A 角色层隔离 seam 不存在**（§14.1 L942）：teammate 天然可见 preset 全部 skill；本设计只做声明+校验+报告缺口。
2. **skill-B 是软隔离**（§13.5 L921–L928）：注入的 skill 文本可能被模型复述或忽略，不能宣称与 tool 硬隔离等价。
3. **h3 catalog 张力**（§4.3）：需父 agent 拍板；本设计给出「沿工具面保留但标注 pack 归属 / 过渡期 grant + 后续收回」的裁定建议。
4. **token 成本**：camera-* 三 skill ≈15K tokens，默认 lazy；每角色 skill 总量需纳入 `budget`（§14.4）。
5. **`.md` 不进 dist**：角色/pack skill 必须用 `.ts` 字符串常量；知识资产 `.md` 走 `assets/**` + `resolveKnowledgePath`（§14.3 L960–L970）。
6. **大 catalog 物理位置不变**：仍在 `<preset>/assets/knowledge/anima-prompt-v1/`，`packs/anima/knowledge/` 只是逻辑指针（§3.1）。

---

## 9. 给父 agent 的汇报摘要

- **三层划分核心结论**：kernel 共享 = 全模型角色可用（`prompt_author/compile/audit/feedback/profile/expand/reverse` + `style_*` 机制）；pack 专属 = `catalog_*`（anima）、`minimax_scenario` 语义（h3）、风格预设数据按 `applies_to` 分流；角色专用 = **只有 skill/persona/rules/grants，不新增工具**，角色层通过 deny/`onlyRoles` 收窄工具面。
- **目录树摘要**：`src/kernel/tools/`（共享工具）↔ `packs/<id>/tools/`（pack 工具）；`packs/<id>/agents/_shared/skills/`（角色共享 skill）↔ `packs/<id>/agents/<role>/skills/`（角色专用 skill）；四者物理分目录，I1/I2/I3 单测校验。
- **需拍板**：§4.3 的 h3 角色 `catalog_search` 归属冲突。
- **纪律**：本轮只新增本文档 `docs/research/2026-11-25-skills-architecture.md`，未改任何 `src/**`。
