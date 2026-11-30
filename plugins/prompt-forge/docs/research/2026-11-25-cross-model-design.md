# 跨模型设计调研：生图 vs 生视频提示词工程真实差异与新模型设计指南

- 日期：2026-11-25
- 角色：cross-model-design（跨模型设计调研）
- 背景：prompt-forge 正在重构成 Model Pack 架构（设计稿 `docs/specs/2026-11-25-model-pack-architecture.md`），当前仅 anima（生图）与 h3（生视频）两个 ready 方言，目标是让新模型（sd/flux 生图、kling/veo 生视频）可低成本接入。
- 纪律：本文所有结论基于真实代码，引用具体路径与行号；**未修改任何 `src/**`**。

---

## 0. 调研范围与方法

阅读的真实代码/文档（均在 `plugins/prompt-forge/` 下，路径省略此前缀）：

| 类别 | 文件 |
|---|---|
| 契约 | `src/pe-framework/dialect/contract.ts`（DialectCapabilities :19-30、DialectContract :54-101） |
| 方言 | `src/pe-framework/dialect/anima.ts`（contract :1203-1263）、`h3.ts`（contract :467-537）、`package.ts`（DialectPackage :18-34） |
| 审计 | `src/pe-framework/audit/rules-h3.ts`（749 行）、`budget.ts`、`tokenizer-h3.ts`、`compositing/audit.ts` |
| schema | `src/pe-framework/schema/h3-shots.ts`、AnimaSlots（`dialect/anima.ts:32-52`） |
| 词库/风格 | `src/pe-framework/aesthetics/lexicon.ts`、`src/pe-framework/styles/schema.ts` |
| 角色设计 | `docs/specs/_section-15-roles.md`（266 行，角色表） |
| 评测 | `src/pe-framework/eval/rubrics/anima.ts`、`rubrics/h3.ts` |
| 硬编码点 | `src/pe-framework/render/envelope.ts`、`intent/core.ts`、`blueprint/project.ts`、`enrich/engine.ts`、`enrich/personas.ts`、`pipeline/judge-assembly.ts`、`src/tools/prompt-author.ts`、`prompt-audit.ts`、`prompt-compile.ts` |
| 既有调研 | `docs/research/2026-09-12-camera-language-research.md`、`docs/research/2026-09-17-h3-reference-projects-deep-analysis.md` |

判据沿用 Model Pack 规格 §0（`docs/specs/2026-11-25-model-pack-architecture.md:11-15`）：**「这段代码换一个模型还要改吗？」**。若答案为是，即为模型相关差异，应归入 pack；若答案为否，属 kernel 可共享机械。

> **术语澄清**：`src/pe-framework/model-capabilities/capabilities.ts` 是 **LLM provider family**（deepseek/glm/qwen-vl/qwen-text/gemma/openai/generic）的承载能力（proneToTruncation / sanitizeLevel / mediaTargets / lockedOutputLang / defaultTemperature），与本文讨论的**生成模型** DialectCapabilities 完全不同，切勿混淆。本文所有 "capabilities" 均指 `dialect/contract.ts:19-30` 的生成模型能力声明。

---

## 1. 生图 vs 生视频差异对照表

> 数据全部取自真实代码；“出处”列给出可核验路径与行号。

| 维度 | 生图（anima） | 生视频（h3） | 出处 |
|---|---|---|---|
| **输出形态** | `AnimaSlots`（`dialect/anima.ts:32-52`）→ `positive`（tag 序列 20–40 个，≤1200 字符）+ `negative`（内容性排除）；targetSlotHint `t2i.prompt` | `H3ShotsInput`（`schema/h3-shots.ts:65-72`）→ `shots[]`，每镜一段自然语言结构化分镜；targetSlotHint `t2v.prompt` | `anima.ts:1203-1220`、`h3.ts:467-475`、`render/envelope.ts:6-10` |
| **镜头语言** | `camera[]` 是**离散角度标签**（from above/below/behind 等），`camera_axes:0`（无连续运镜轴）；景别走 tag（full body / close-up），焦距/景深类词`anima.ts:582-606` LIGHTING_BAN + 词表全 MISS（见 §1.1） | `camera_axes:3`；运镜写成自然英语动作句（dolly/pan/tracking/orbit/crane/handheld + 幅度/速度），`H3Shot.camera`；景别枚举 CU/MCU/MS/FS/WS，切点 `At MM:SS.mmm, the camera cuts to …` | `anima.ts:1238-1247`、`h3.ts:510-520`、`rules-h3.ts:14-17,137-151`、`_section-15-roles.md:159-177` |
| **时长** | `duration_range:[0,0]`（无时间轴概念），`max_shots_formula` 缺省 | `duration_range:[4,15]` 秒（`MIN=4.0/MAX=15.0`），`max_shots_formula:'1 + floor((duration - 1) / 3)'`，审计强制 4≤duration≤15、镜号连号、切点严格递增 | `schema/h3-shots.ts:10-16`、`rules-h3.ts:65-122`、`anima.ts:1244-1245`、`h3.ts:516-518` |
| **负向框** | `native_negative:true`；base policy `mandatoryNegative` 9 项（score_1..3 / artist name / blurry / jpeg artifacts / chromatic aberration，`anima.ts:136-164`）；writer 只产内容性排除（≤3 条） | `native_negative:false`；负向需求**正向改写**并出 advisory，禁止独立负向字段；rubric 无 negative 维度 | `anima.ts:1239,136-164`、`h3.ts:511`、`_section-15-roles.md:80,116`、`rubrics/h3.ts:10-56` |
| **音频/台词** | `supports_audio:false` / `supports_dialogue:false`；无音轨字段 | `supports_audio:true` / `supports_dialogue:true`；`overall_soundscape`、`shot.ambient/music`、对白 `<d>[语言] 文本</d>`；soundscape/music 分离且禁 `<d>` 混入 | `anima.ts:1240-1241`、`h3.ts:512-513`、`rules-h3.ts:161-171`、`schema/h3-shots.ts:36-62` |
| **连续性** | 无跨帧/跨镜概念；关注 tag 内部矛盾（contradiction rubric .2）与权重序（tag-order .1） | 强连续性：`who` 必须在前镜出现、`carry` 承接、四通道 handoff（continuity_handoff / appearance_lock / spatial_landmarks / dialogue_anchor）；rubric cross-shot-consistency .2、continuity-exit-entry .1 | `schema/h3-shots.ts:36-62`、`rubrics/h3.ts:22-23,49-50`、`_section-15-roles.md:178-187` |
| **审计规则** | 四机器门：`fabricated_tag`(critical，verbatim 豁免)、`duplicate_tag`(critical)、`tag_order`(important)、`nl_tag_overlap`(critical，词面/向量≥0.85)；20≤tag≤40、≤1200 字符 | `auditH3Full`：字段顺序/字段集（T2VA/I2VA/REF2VA 三套）、切点、镜数、时长、引用标签解析、`char_budget`、对白/声音分离；`contractGatesH3` 5 类闸门（parse_request/shot_duration_*/ref_count/refs_on_stage_rejected）；severity 默认 critical，`shot_execution` important | `compositing/audit.ts:1-6,36-39,54-145`、`rules-h3.ts:19-36,38-56,65-122,276-287,292-405,497-546` |
| **token 预算** | `budget_quality_cap:0`、`max_prompt_chars:0`（无 stage 预算门）；tag 数/字符预算在 writer/audit 确定性裁剪 | `budget_quality_cap = max(STAGE_QUALITY_CAPS_DIRECTOR)=4800`；stage caps t2va 1200 → ref2va 2400，director 2800 → 4800；`H3_CONTEXT_LIMIT=262144`、`MAX_PROMPT_CHARS=7000`；BPE tokenizer（vocab 151,643）实测，失败回退 `ceil(chars/4)`；质量超限仅 advisory 不 critical | `anima.ts:1246-1247`、`budget.ts:10-35,79-129`、`tokenizer-h3.ts:1-29`、`schema/h3-shots.ts:10-16` |
| **风格预设** | `applies_to` 含 `anima`；`fragments.image`、`negative_hints`、`artist_hints`（画师名是 tag）；sensitive/explicit 预设仅允许 `['anima']` | `applies_to` 含 `h3`；`fragments.video`；风格用于 beat-director 节奏/氛围，不产画师 tag；无 negative_hints 消费 | `styles/schema.ts:34-49,58-85`、`_section-15-roles.md:139-147` |
| **知识源** | 词库真相 `tag-catalog.sqlite`（tags 1,376,178 行 + aliases 36,725 行，用 `anima_form` 查）+ 向量语义检索；`assertAnimaCatalog(checksum)` | H3 BPE tokenizer（`minimax-h3-prompt/tokenizer.json`，snapshot `h3-qwen3-vl`）+ 官方场景/镜头语言调研文档；`assertH3Tokenizer` warn 不硬崩 | `_section-15-roles.md:235-249`、`tokenizer-h3.ts:19-29`、`resources/manifest.ts:12-47` |
| **闸门/失败语义** | 有 fail-open：`fallbackCompose` 兜底 + advisory `writer_fallback_used`；修复轮 `MAX_CORRECTIONS=2` 整篇修复；无审批闸 | 无 fail-open；`await_user_approval` / `resume_storyboard` 审批闸 + `source_script_hash` 校验；`SHOTS_PER_REPAIR=2` 按镜批量修、`REPAIRABLE_KEYS` 冻结；mentionsId 正则边界（B01-S1 vs B01-S10） | `docs/specs/2026-11-25-model-pack-architecture.md:509-629`、`h3.ts:485-501` |

### 1.1 差异的课程性结论（最容易被忽略的三点）

1. **同名字段语义相反**：`camera_axes` 在 anima 为 0 而非「无摄像机」，是刻意的——anima 的 `camera[]` 是离散角度 tag，不是连续运镜轴；把新模型硬塞进「camera_axes>0 即视频」的判断会误判。（`anima.ts:1238-1247`）
2. **负向能力决定 schema 形状而非分支**：h3 `native_negative:false` 时的处理是「字段根本不存在 + 正向改写 advisory」，不是「保留 negative 字段再 if 跳过」。这正是 Model Pack 规格 §1.2 问题⑤的核心诉求（`docs/specs/2026-11-25-model-pack-architecture.md:88`）。
3. **镜头语言词库不是通用资产**：`aesthetics/lexicon.ts:5-8,10-26` 的 CinemaLexicon 虽汇集可灵/Veo 运镜词，但 anima 词表对 `24mm lens` / `rim light` / `rule of thirds` 等**全 MISS**（`_section-15-roles.md:243`），只能降级到 NL 尾句；同一词在 h3 却是合法运镜/光线描述。**镜头语言必须随 pack 走，不能全局共享**。

---

## 2. 从 capabilities 派生输出 schema 的可行性分析

### 2.1 现成的读取点已经存在

`src/pe-framework/dialect/package.ts:18-34` 定义 `DialectPackage extends DialectContract`，强制 `capabilities` / `constraints` / `aesthetics` 三字段齐备，`getDialectPackage(target:string)` 接受任意字符串（注释明确写了测试用 `'flux'`），未注册或字段不全返回 `undefined`。这是 **`capabilities → schema` 派生的天然入口**，无需新造抽象。

### 2.2 可直接派生的字段（高置信）

| 目标字段 / 行为 | 派生自 | 派生规则 | 证据 |
|---|---|---|---|
| 输出是否含 `negative` | `native_negative` | true 时 schema 含 `negative` 槽位；false 时**不生成该字段**（非 if 跳过） | `contract.ts:20`、`anima.ts:1239`、`h3.ts:511` |
| 输出是否含 `soundscape` / `dialogue` | `supports_audio` / `supports_dialogue` | 分别控制字段是否存在；h3 两者 true，音频三分归属 | `contract.ts:21-22`、`h3.ts:512-513` |
| 输出是否含 `shots[]` + `duration_seconds` | `media_targets` 含 `'video'` 且 `duration_range[1]>0` | 静态图模型不生成时间轴字段 | `contract.ts:24,26`、`anima.ts:1244`、`h3.ts:516-518` |
| `max_shots` 上限 | `max_shots_formula` + `duration_range` | h3 的 `max_shots()`（`schema/h3-shots.ts:109-111`）是按公式投影；新视频模型换公式即可 | `contract.ts:27`、`schema/h3-shots.ts:10-16` |
| `max_prompt_chars` 契约闸门 | `max_prompt_chars` | 0 表示不启用该 gate（anima）；非 0 则注入 budget/audit | `contract.ts:28`、`anima.ts:1246`、`h3.ts:519` |
| stage token 质量上限 | `budget_quality_cap` | 注入 budget 报告；0 表示无 stage 预算门 | `contract.ts:29`、`budget.ts:79-129` |
| `target_slot_hint` | `media_targets` + 模型 id | 生图→`t2i.prompt`、生视频→`t2v.prompt`；现写死在 `render/envelope.ts:6-10`，应读 contract.targetSlotHint（已存在） | `contract.ts:71-101`、`anima.ts:1205`、`h3.ts:469` |
| aspect ratio 枚举 | `aspect_ratios` | 二者当前同为 5 项，但字段已抽象，新模型可不同 | `contract.ts:25`、`anima.ts:1242`、`h3.ts:515` |

### 2.3 不应由 capabilities 派生、必须留在 pack（控制流与领域知识）

Model Pack 规格 §2.2 硬约束 C（`docs/specs/2026-11-25-model-pack-architecture.md:113`）明确否决了「通用管线解释器 `runPipeline(spec)`」：真实差异会被逼进 hook，hook 比手写控制流更长。以下字段即使能被 encodes 成 JSON 也**不该**用来驱动通用流程：

- **镜头语言词表与语法**（`aesthetics/lexicon.ts`、`_section-15-roles.md:159-177` 的官方 H3 语法）：这是领域知识，不是布尔开关；应随 pack 的 `knowledge` / `styles` / agent skill 走。
- **审计规则集**：anima 的 `fabricated_tag`/`tag_order` 与 h3 的 `cut_timestamps`/`dialogue_markup` 是完全不同的规则实现（不是同一规则的参数化），应放 `packs/<id>/audit/`。
- **审批闸与修复粒度**：h3 的 `await_user_approval`、`SHOTS_PER_REPAIR=2`、`REPAIRABLE_KEYS` 冻结属编排控制流（`docs/specs/2026-11-25-model-pack-architecture.md:607-629`），anima 没有对应物；通用解释器无法表达「有/无审批闸」这种结构性差异。
- **失败语义**：anima fail-open vs h3 no-fail-open（同上 :509-604）是策略，不是能力位。

### 2.4 可行性结论

**部分可行，推荐「capabilities 负责形状、pack 负责内容」的分工**：

1. 用 `getDialectPackage(target).capabilities` 生成一个**薄输出形状描述符**（有哪些顶层字段、各字段基数、预算上限），供 envelope 与工具层消除 `if (target === ...)`——目前 `render/envelope.ts:6-10`、`intent/core.ts:217-228` 的分支都可改为查表。
2. 字段的**取值语法、审计、人员、知识源**由 pack 自持；不要把 `camera_axes` 等数值当作「视频模型判定式」（见 §1.1）。
3. 引入新能力维度时优先扩 `DialectCapabilities`（`contract.ts:19-30`）；但每加一个能力位都要问一句「它改变的是**字段是否存在**还是**控制流**」，后者归 pack，不归 capabilities。
4. 特别提醒：`Target` 类型当前是 `'anima' | 'h3' | 'sd' | 'generic'`（`src/pe-framework/types.ts:1`），没有 `flux` / `kling` / `veo`。加新模型需扩这个联合类型并同步所有 `as 'anima' | 'h3'` 断言（见 §4）。

---

## 3. 新模型设计 Checklist

### 3.1 通用前置项（两类模型都要）

- [ ] 注册 `Target` 联合类型（`src/pe-framework/types.ts:1`）并新建 `DialectContract`（挂齐 capabilities/constraints/aesthetics，否则 `getDialectPackage` 返回 undefined，`package.ts:29-33`）。
- [ ] 在 `PACKS` 数组加一行（`docs/specs/2026-11-25-model-pack-architecture.md:705-716`），不改 kernel/tools。
- [ ] 声明 `KnowledgeSpec`（`docs/specs/2026-11-25-model-pack-architecture.md:430-451`）并用 `assertKnowledge` 替代硬编码 `assert*`（现 `resources/manifest.ts:12-47`）。
- [ ] 定义 pack 专属 rubric（`src/pe-framework/eval/rubrics/` 现有 anima/h3 两套权重）。
- [ ] `sensitive/explicit` 评级支持策略：现 `styles/schema.ts:58-85` 只允许 `['anima']`，新模型若需 NSFW 必须显式扩展该校验。

### 3.2 新增生图模型（如 sd / flux）

| 设计项 | 必须产物 | 依据 / 注意 |
|---|---|---|
| **角色** | 至少 `intent / lexicon / enrich / writer / auditor / repairer` 六角色五件套（persona/rules/grants/skill/index；`_section-15-roles.md:13` R1）。writer 是「tag 或自然语言」取决于模型词表：SD 常用自然语言 prompt + 权重语法，Flux 偏自然语言——**不要照抄 anima 的 tag 序列 persona** | `_section-15-roles.md:19-112`；anima writer persona 见规格 :357-428 |
| **镜头语言** | 定义该模型认可的「景别/机位/焦距/光效」词表与真值来源；若沿用 `aesthetics/lexicon.ts` 的 CinemaLexicon，必须逐词验证目标模型 tokenizer/训练分布（anima 词表对 24mm/rim light 全 MISS 是前车之鉴，`_section-15-roles.md:243`） | `aesthetics/lexicon.ts:10-26`、`_section-15-roles.md:235-249` |
| **token 预算** | 设定 `max_prompt_chars` 与 `budget_quality_cap`（SD/Flux 常以 75-token/77-token 分块为单位）；确认是否需要 stage 预算门，若无则两者设 0 仿 anima | `contract.ts:28-29`、`anima.ts:1246-1247` |
| **审计门** | 若模型无 catalog 词表，anima 的 fabricated_tag/tag_order 门**不适用**，改为自然语言审计（语义一致性、概念覆盖）；若有词表则复用四门并下沉到 pack | `compositing/audit.ts:1-6`、`_section-15-roles.md:80-96` |
| **知识资产** | SD/Flux 需要自己的词表/负向词表/ LoRA 触发词事实文件；`KnowledgeSpec.vocabulary` 填对应 skillDir/asset；`negative_hints` 由 pack 提供，不复用 anima `mandatoryNegative` | `styles/schema.ts:34-49`、`anima.ts:136-164`、`docs/specs/...:430-451` |
| **风格预设** | `applies_to` 加 `'sd'`（`schema.ts:37` 已预留该枚举）；`fragments.image` 复用需评估，画师 tag 仅在有对应词表时有效 | `styles/schema.ts:34-49` |

### 3.3 新增生视频模型（如 kling / veo）

| 设计项 | 必须产物 | 依据 / 注意 |
|---|---|---|
| **角色** | 至少 `script-analyst / beat-director / reference-planner / shot-writer / continuity-auditor / shot-repairer / approver` 七角色（`_section-15-roles.md:120-205`）；shot-writer **一镜一次调用**（:162）；若模型不需要审批闸，approver 可退化为规则卡而非 LLM 角色 | `_section-15-roles.md:114-205` |
| **镜头语言** | 定义该模型运镜语法（kling 有运镜控制字段、veo 有 camera 指令）；声明 `camera_axes` 数值、`supports_dialogue`、`supports_audio`；**不要照抄 h3 的 `<d>` 对白标记与 `At MM:SS.mmm` 切点**，除非目标模型也是纯提示词驱动 | `h3.ts:510-520`、`rules-h3.ts:14-17,153-171`、`_section-15-roles.md:159-177` |
| **token 预算** | 新的 tokenizer/BPE 与 `budget_quality_cap`；若目标模型有官方 token 限制，重新定 `MAX_PROMPT_CHARS` 与 stage caps；`_section-15-roles.md:118` 指出 H3 本地 7000 字符远小于官方 Context-IR 体量，新模型须重新核算而非继承 | `budget.ts:10-35`、`tokenizer-h3.ts:1-29`、`schema/h3-shots.ts:10-16` |
| **审计门** | 重写 `contractGates`/`audit*`：时长范围、镜数公式、切点语法、引用上限随模型变；severity 分级（h3 默认 critical、shot_execution important）需重新标定 | `rules-h3.ts:276-405` |
| **知识资产** | 官方场景模板/镜头语言库/参考项目调研（类比 `docs/research/2026-09-17-h3-reference-projects-deep-analysis.md`）；`KnowledgeSpec.tokenizer` 指向新 tokenizer 资产，snapshot 字段必填 | `docs/specs/...:430-451`、`tokenizer-h3.ts:19-29` |
| **审批/断点** | 决定是否需要 `await_user_approval` + `resume_storyboard` + 剧本 hash 校验；这是**编排差异不是能力位**，写进 pack 的 `run()`，不进 kernel | `docs/specs/...:607-629`、`_section-15-roles.md:200-205` |

---

## 4. 当前架构硬编码点清单与 pack 化消除方案

### 4.1 硬编码点（均已用 grep 核验真实存在）

| # | 位置 | 硬编码内容 | 对新模型的影响 |
|---|---|---|---|
| H1 | `src/pe-framework/types.ts:1` | `Target = 'anima' \| 'h3' \| 'sd' \| 'generic'` | flux/kling/veo 无法作为合法 target |
| H2 | `src/pe-framework/render/envelope.ts:6-10` | `targetSlotHint` 写死 h3/anima/else | 新模型一律退化为 `generic.prompt` |
| H3 | `src/pe-framework/render/envelope.ts:20-28,39-52` | `CONTRACT_GATE_RULES` 集合 + `computeNextAction` 规则名白名单 | 新审计规则名若不入集合，失败语义一律 `manual` 而非 `retry_input` |
| H4 | `src/pe-framework/intent/core.ts:217-228` | `if anima → slots` / `if h3 → shots` / else 抛「Intent Provider 未知 target」 | 新模型 intent 解析直接抛错 |
| H5 | `src/pe-framework/blueprint/project.ts:231-243` | `getDialectPackage('h3')` 写死取 duration_range/max_shots | 新视频模型投影拿到 h3 的时长/镜数约束 |
| H6 | `src/pe-framework/enrich/engine.ts:33,69,72,107` + `enrich/personas.ts:14` | target==='anima' 控制艺术指导菜单/输出语言 | 新模型 enrich 行为等同「非 anima」默认分支，无法定制 |
| H7 | `src/pe-framework/pipeline/judge-assembly.ts:31-33` | target==='anima' 选 judge 装配 | 新模型 judge 维度错配 |
| H8 | `src/tools/prompt-author.ts`（:596-598,655,1130,1154,1203,1248,1271-1283,1409,1429,1456,1490,1501,1727,1771,1911,1933,1942） | 大量 `target === 'anima'/'h3'` 分支（compositingMode、persona/schema、art_direction_ignored_h3、outputLang、blueprint 分支等） | 工具层 2019 行，加模型必须逐处补分支（规格 §1.1 指为最大文件） |
| H9 | `src/tools/prompt-audit.ts:14,75,157-160,176` | target 联合类型只认 anima\|h3，handler 二分 | 新模型无法调用纯审计工具 |
| H10 | `src/tools/prompt-compile.ts:131,142` | `if target === 'anima'` / `if target !== 'h3'` | 新模型编译走不到正确方言 |
| H11 | `src/pe-framework/resources/manifest.ts:12-47` | `assertAnimaCatalog(checksum)` / `assertH3Tokenizer(snapshot_id 'h3-qwen3-vl')` 硬编码 | 新模型知识资产没有就绪检查入口 |
| H12 | `src/pe-framework/styles/schema.ts:58-85` | sensitive/explicit 只允许 `['anima']` | 新模型无法提供 NSFW 预设 |
| H13 | `src/pe-framework/compositing/orchestrate.ts`(284 行) vs `directing/orchestrate.ts`(507 行) | 两套独立编排，无共同容器 | 新视频模型要么复制 507 行，要么塞进 h3 分支（规格 §1.2 问题①） |

### 4.2 pack 化后如何消除（对照 Model Pack 规格 §5/§2.2）

| 原则 | 做法 | 对应硬编码 |
|---|---|---|
| **kernel 零 target 分支**（规格 §2.2 A，验收 `grep -r "target === '" src/kernel/` 为空） | `computeNextAction` 改读 `pack.contract.capabilities` 与 pack 导出的 `retryableRules`；`targetSlotHint` 直接返回 `getDialectPackage(target)?.targetSlotHint`（contract 已有该字段） | H2、H3 |
| **intent 形状由 capabilities 决定**（§2.4） | `intent/core.ts:217-228` 改为按 `media_targets`/`duration_range` 决定 slots vs shots vs 新形状；未知形状由 pack 的 `normalize` 处理 | H1、H4 |
| **pack 自带编排** | 新视频模型在 `src/packs/<id>/pipeline/index.ts` 手写控制流（可复用 `kernel/steps/` 的 retryParse/parallel/fanOut/task-text，规格 :117-124），不再复制 `directing/orchestrate.ts` | H13 |
| **工具变薄壳**（规格 :657-702） | `prompt-author.ts` / `prompt-audit.ts` / `prompt-compile.ts` 改为解析参数 → `PACKS[id].run()` → kernel 装配 envelope；所有 `target === ...` 分支移入各自 pack | H8、H9、H10 |
| **知识指针化**（规格 :224-241,430-451） | `assertAnimaCatalog` / `assertH3Tokenizer` 统一为 `assertKnowledge(KnowledgeSpec)`，按 pack 声明的 skillDir/asset/snapshotId 校验 | H11 |
| **契约字段而非 if**（规格 §1.2 问题⑤） | negative/audio/dialogue 等字段按 capabilities **决定字段是否存在**；anima 保留 negative、h3 不生成 negative，而非「生成后 if 跳过」 | H8（部分） |
| **风格/评级随 pack** | `applies_to` 校验改为注册表驱动（读 pack 声明的 rating policy），不再写死 `['anima']` | H12 |
| **时长/镜数来自当前 pack** | `blueprint/project.ts:231-243` 改为从传入的 pack dialect 读取，不写死 `'h3'` | H5 |
| **enrich/judge 差异化下沉** | `enrich/engine.ts`、`judge-assembly.ts` 的 target 分支改为读 pack 的 `aesthetics` / rubric 声明 | H6、H7 |

### 4.3 验收标准（引自规格 :751-808）

加一个新模型时，只允许改：
- `src/packs/<id>/**`
- `assets/packs/<id>/**`
- `registry.ts` 的 `PACKS` 数组一行
- `docs/packs/<id>.md`

`src/kernel/**` 与 `src/tools/**` 必须零改动；`grep -r "target === '" src/kernel/` 结果为空。

---

## 5. 一句话总结

生图与生视频的差异**不是参数差异而是形态差异**：一个产出带负向框的 tag/文本序列、无时间轴、审计围绕词表证据；一个产出带切点与对白的多镜分镜、有时长/连续性/审批闸、审计围绕时序与跨镜一致性。`DialectCapabilities`（`contract.ts:19-30`）已经能表达大部分**字段形状**差异，但镜头语言、审计规则、编排控制流属于 pack 的领域知识，不能靠扩布尔位或通用解释器解决。新模型设计应「capabilities 定形状、pack 定内容与流程、kernel 保持模型无关」，并优先消除 §4.1 列出的 13 个硬编码点。

---

## 附录 A：证据索引（按本文引用频次）

- `docs/specs/2026-11-25-model-pack-architecture.md` — 架构规格（§0/§1.2/§2.2/§3/§5/§7）
- `docs/specs/_section-15-roles.md` — 角色表、token 预算、注意力排布、Anima 词表真相/陷阱清单、现存缺陷 D1–D11
- `src/pe-framework/dialect/contract.ts` — DialectCapabilities / DialectContract
- `src/pe-framework/dialect/anima.ts` / `h3.ts` — 两方言能力声明与 contract
- `src/pe-framework/dialect/package.ts` — DialectPackage 读取点
- `src/pe-framework/schema/h3-shots.ts` — H3 常量与 Shot/Reference schema
- `src/pe-framework/audit/rules-h3.ts` / `budget.ts` / `tokenizer-h3.ts` — H3 审计与预算
- `src/pe-framework/compositing/audit.ts` — anima 四机器门
- `src/pe-framework/aesthetics/lexicon.ts` — 电影摄影词库
- `src/pe-framework/styles/schema.ts` — StylePresetV2
- `src/pe-framework/eval/rubrics/anima.ts` / `h3.ts` — 质量维度权重
- `src/pe-framework/render/envelope.ts`、`intent/core.ts`、`blueprint/project.ts`、`enrich/engine.ts`、`enrich/personas.ts`、`pipeline/judge-assembly.ts`、`src/tools/prompt-author.ts`、`prompt-audit.ts`、`prompt-compile.ts`、`resources/manifest.ts` — 硬编码点
