# prompt-forge Model Pack 架构设计

- **状态**：已定稿（2026-11-25 实现裁定完成，进入 P0 实施）
- **日期**：2026-11-25
- **作者**：DSH agent（依据 2026-11-25 会话裁定）
- **前置**：`docs/specs/2026-09-17-agentic-pipeline-redesign.md`（anima compositing）、`docs/specs/2026-09-17-h3-agentic-directing-pipeline-design.md`（h3 directing）
- **关联图**：`docs/prompt-forge-pack-architecture.png` / `.svg`（源：`docs/prompt-forge-pack-architecture.drawai`）
- **实现裁定**：`docs/specs/2026-11-25-role-design-adjudication.md`（基线 vs 目标角色集、h3 catalog 张力、D1–D11 归属）
- **四路调研**：`docs/research/2026-11-25-{anima-roles,h3-roles,skills-architecture,cross-model-design}.md`

---

## 0. 一句话

把「一个模型需要的一切」收进一个自包含的 **pack**（契约 + 编排 + 团队 + 规则 + 知识 + 风格 + 文档），把「与模型无关的机械」收进 **kernel**（调 LLM、重试、拼信封、拼 taskText 骨架）。

判据只有一句：**「这段代码换一个模型还要改吗？」要改的进 pack，不要改的进 kernel。**

---

## 1. 背景：为什么现在的结构撑不住

### 1.1 现状规模

截至本设计撰写时（`plugins/prompt-forge/`）：

| 项 | 数量 |
|---|---|
| `src/**/*.ts` | 157 个文件 / 28,894 行 |
| `tests/**/*.test.ts` | 172 个文件 |
| 风格预设 | 82 个 JSON |
| 已注册工具 | 14 个 |
| 已 ready 的目标方言 | 2 个（anima / h3） |
| 占位但未实现 | `sd` / `generic`（`dialect.status = pending`） |

单文件最大：`src/tools/prompt-author.ts` 2,019 行（113 KB）。

### 1.2 五个具体问题

**问题 1：编排逻辑按目标写在两个目录里，且没有共同容器。**

```
src/pe-framework/compositing/orchestrate.ts   284 行   ← anima
src/pe-framework/directing/orchestrate.ts     507 行   ← h3
```

两者形状高度相似（分析 → 计划 → 成文 → 双轨审核 → 修复循环 → 信封），但**没有任何结构性标记说明它们属于不同的模型**。新人（或 agent）读目录会以为 `compositing` 和 `directing` 是两种「技术手段」，而实际它们是两个模型的**业务流程**。

**问题 2：角色 persona 与编排、与工具、与知识混在同一层。**

anima 的 writer 在 `compositing/writer.ts`，h3 的 writer 在 `directing/prompts.ts`。两者**角色同名、职责同名、persona 完全不同**，但目录结构不体现这一点，容易被误认为可以合并（本设计的上一版草案正是这样误判的）。

**问题 3：知识层硬编码在共享目录，无法承载第三个模型。**

```
src/pe-framework/dialect/anima-catalog.ts     FTS5 + 1.39M 行词表
src/pe-framework/dialect/anima-vector.ts      e5-small 向量兜底
src/resources/manifest.ts                     assertAnimaCatalog() / assertH3Tokenizer()
```

`manifest.ts` 里两个 `assert*` 函数是硬编码的；第三个模型需要 tokenizer 之外的第三种证据源时，只能继续往这个文件里加 `if`。

**问题 4：工具层承担了不该承担的编排职责。**

`prompt-author.ts` 2,019 行里含：

```ts
if (target === 'h3' && !blueprint_id) { /* directing 路径 */ }
else { /* anima compositing 或 blueprint_id 增量 */ }
```

以及预检、art_direction 校验、intent provider 选择、roleRunner 构造、WorkflowEngine 装配。**加第三个模型意味着改这个文件。**

**问题 5：`DialectCapabilities` 声明了但没被消费。**

```ts
type DialectCapabilities = {
  native_negative: boolean
  supports_audio: boolean
  camera_axes: string[]
  duration_range: [number, number]
  max_shots_formula?: string
  max_prompt_chars?: number
  budget_quality_cap?: number
}
```

这些字段存在，但 compose 角色的输出 schema 仍然各写各的。加一个「不支持负向提示词」的模型时，需要的是**字段根本不存在**，而不是一个 `if` 分支。

---

## 2. 核心原则

### 2.1 分界

```
kernel/   = 纯机械    怎么调 LLM、怎么重试、怎么拼信封、怎么拼 taskText 骨架
packs/<id>/ = 一个模型的一切   契约、编排、团队 persona、审计规则、知识、风格、文档
```

### 2.2 三条硬约束

**约束 A：kernel 里不允许出现 target 分支判断。**

不允许 `if (target === 'h3')`，也不允许 `switch (dialect.id)`。发现一个就是一处错误的分界。

**约束 B：pack 之间不允许横向依赖。**

`packs/anima/` 不得 import `packs/h3/` 的任何东西。共享需求一律下沉到 `kernel/` 或 `assets/shared/`。

**约束 C：不引入通用管线解释器。**

明确**不做** `runPipeline(spec)` 这类声明式抽象。理由：两个模型的真实差异（闸门、按镜修复、可修复键冻结、fail-open 兜底）会被逼进 hook，最终 hook 比手写控制流更长、更难读。

> **本节是全文档最重要的一条。** 上一版草案提出「一个通用解释器 + 两份 30 行声明」，被否决；否决理由记录在此，避免重复踩坑。

### 2.3 共享积木，不共享流程

pack 之间**可以**共享的是**语法级积木**（`kernel/steps/`）：

- `retryParse` —— 解析失败回喂重试
- `parallel` —— 双轨并发
- `fanOut` —— 按镜扇出 + 并发上限
- `task-text` —— 五槽位骨架拼装（persona 正文由 pack 传入）

pack 之间**不共享**的是**控制流**：阶段顺序、闸门位置、修复粒度、兜底策略、循环次数。

---

## 3. 目标目录结构

```
plugins/prompt-forge/
├── src/
│   ├── plugin/                          # 装配（host 侧）
│   │   ├── index.ts                     # apply(): 扫 PACKS → 校验 → 注册工具
│   │   ├── config.ts                    # schemastery Config
│   │   └── registry.ts                  # ModelPack 注册表 + 启动校验
│   │
│   ├── kernel/                          # ★ 共享内核：只有机械，没有流程
│   │   ├── llm/                         # transport(team-only) · route(三环) · complete · cancel · json-extract
│   │   ├── workflow/                    # engine(runRole·重试·改名·trace) · guard(嵌套) · registry
│   │   ├── steps/                       # ★ 可选积木（不是强制框架）
│   │   │   ├── retry-parse.ts
│   │   │   ├── parallel.ts
│   │   │   ├── fan-out.ts
│   │   │   └── task-text.ts             # 五槽位骨架
│   │   ├── stage/                       # runStage 确定性内核
│   │   ├── envelope/                    # 信封骨架 · next_action · targetSlotHint
│   │   ├── grants/                      # ★ 授权唯一真源（tool/skill × global/pack/role）
│   │   │   ├── types.ts                #   ToolGrant · SkillGrant · RoleGrants
│   │   │   ├── resolve.ts              #   三层并集 + deny 优先（纯函数，零 IO）
│   │   │   ├── validate.ts             #   加载期 fail-fast（未知名/跨 pack/重名）
│   │   │   └── enforce.ts              #   运行时：ToolGuard + 角色 prompt 过滤
│   │   ├── safety/                      # rating · boundaries（任何 LLM 之前）
│   │   ├── store/                       # blueprint-repo · feedback-store
│   │   └── resources/                   # presetRoot · manifest(assertKnowledge 泛化)
│   │
│   ├── packs/                           # ★★ 每个模型一个自包含包
│   │   ├── anima/
│   │   │   ├── pack.ts                  # ModelPack 装配（唯一出口）
│   │   │   ├── dialect/                 # normalize / compile / audit / budget / capabilities
│   │   │   ├── pipeline/                # 自己的编排，手写控制流
│   │   │   │   ├── index.ts             #   五阶段
│   │   │   │   └── fallback.ts          #   deterministicCompose（anima 独有）
│   │   │   ├── agents/                  # 自己的团队：一角色一目录
│   │   │   │   ├── index.ts            #   AgentTeam 装配（roles 表 + grants 解析入口）
│   │   │   │   ├── _shared/            #   ★ L1 pack 内共享（下划线 = 非角色，见 §14.2）
│   │   │   │   │   ├── persona-base.ts #     共享人设前缀
│   │   │   │   │   ├── rules-common.ts #     共享行为谓词
│   │   │   │   │   └── grants.ts       #     pack 级 ToolGrant/SkillGrant
│   │   │   │   ├── author/             #   L2 角色专用：index/persona/rules/grants/skill
│   │   │   │   ├── enrich/
│   │   │   │   ├── writer/             #   与 h3 writer 毫无共同句的 persona
│   │   │   │   ├── auditor/
│   │   │   │   └── repairer/
│   │   │   ├── audit/                   # 零 LLM 规则
│   │   │   ├── knowledge/               # catalog(FTS5) · vector(e5-small)
│   │   │   ├── styles/                  # 该模型风格族加载器
│   │   │   └── docs/                    # 使用文档 + few-shot
│   │   │
│   │   ├── h3/
│   │   │   ├── pack.ts
│   │   │   ├── dialect/
│   │   │   ├── pipeline/
│   │   │   │   ├── index.ts             #   S1→S2→闸门→S3→双轨→按镜修复
│   │   │   │   └── resume.ts            #   检查点续跑（h3 独有）
│   │   │   ├── agents/                  # 自己的团队：一角色一目录
│   │   │   │   ├── index.ts            #   AgentTeam 装配
│   │   │   │   ├── _shared/            #   ★ L1 pack 内共享
│   │   │   │   │   ├── persona-base.ts
│   │   │   │   │   ├── rules-common.ts #     分镜纪律 · 时长约束
│   │   │   │   │   └── grants.ts
│   │   │   │   ├── script-analyst/
│   │   │   │   ├── beat-director/
│   │   │   │   ├── writer/             #   与 anima writer 完全不同的 persona
│   │   │   │   ├── continuity-auditor/
│   │   │   │   └── shot-repairer/
│   │   │   ├── audit/                   # auditH3Full 规则集
│   │   │   ├── knowledge/               # tokenizer 计数
│   │   │   ├── checkpoint/              # await_user_approval 状态（h3 独有，不做通用）
│   │   │   └── docs/
│   │   │
│   │   └── _template/                   # ★ 新模型脚手架（空壳 + 注释 + TODO）
│   │
│   ├── tools/                           # 14 个工具：薄壳，委派给 pack
│   └── resolver/                        # profile / minimax 场景（模型无关）
│
├── assets/
│   ├── packs/
│   │   ├── anima/
│   │   │   ├── knowledge/               # tag-catalog.sqlite · tags.sqlite · 向量库
│   │   │   ├── styles/                  # 该模型风格预设 json
│   │   │   └── rubric/
│   │   └── h3/
│   │       ├── knowledge/               # tokenizer.json
│   │       └── rubric/
│   └── shared/                          # 跨模型共享（36 张艺术指导卡 · 通用 profile）
│
└── docs/
    ├── architecture.md
    ├── packs/{anima,h3}.md
    └── specs/
```

### 3.1 关于 knowledge 资产的物理位置

**注意一个容易搞错的点**：真正的 `tag-catalog.sqlite`（FTS5，约 1.39M 行）**不在插件目录内**，而在 preset 层：

```
<preset>/assets/knowledge/anima-prompt-v1/tag-catalog.sqlite
<preset>/assets/knowledge/anima-prompt-v1/manifest.json
```

由 `resources/resolve.ts` 的 `resolveKnowledgePath({ skillDir, asset })` 三级解析：

1. `<root>/assets/knowledge/<skillDir>/<asset>`（新位）
2. `<root>/skills/<skillDir>/knowledge/<asset>`（旧位）
3. 返回新路径（调用方兜底）

`root` 解析序：`_presetRoot`（`setPresetRoot` 注入）→ `DSH_COMFYUI_PRESET_ROOT` → `fallbackPresetRoot()`（从 `import.meta.url` 回溯找 `plugins/prompt-forge` 段）。

因此 pack 的 `knowledge` 声明是**逻辑指针**（`kind` + `skillDir` + `asset`），由 kernel 的 resolver 落到物理路径。`assets/packs/<id>/knowledge/` 只放**插件自带的小资产**（tokenizer 清单、rubric 文本）；大库仍在 preset 层。

---

## 4. 旧 → 新映射

纯搬移，零逻辑变更。`git mv` 即可。

| 现状 | 之后 | 备注 |
|---|---|---|
| `pe-framework/dialect/anima.ts` | `packs/anima/dialect/` | 拆为 contract/compile/audit/budget 多文件 |
| `pe-framework/dialect/h3.ts` | `packs/h3/dialect/` | 同上 |
| `pe-framework/dialect/anima-catalog.ts` | `packs/anima/knowledge/catalog.ts` | |
| `pe-framework/dialect/anima-vector.ts` | `packs/anima/knowledge/vector.ts` | |
| `pe-framework/compositing/orchestrate.ts` | `packs/anima/pipeline/index.ts` | |
| `pe-framework/compositing/{writer,auditor,repair,enrich}.ts` | `packs/anima/agents/{writer,auditor,repairer,enrich}.ts` | |
| `pe-framework/compositing/compose.ts` | `packs/anima/pipeline/fallback.ts` | `deterministicCompose` |
| `pe-framework/compositing/audit.ts` | `packs/anima/audit/rules.ts` | 零 LLM 谓词 |
| `pe-framework/compositing/verbatim.ts` | `packs/anima/audit/verbatim.ts` | 用户原文豁免 |
| `pe-framework/directing/orchestrate.ts` | `packs/h3/pipeline/index.ts` | |
| `pe-framework/directing/{prompts}.ts` | `packs/h3/agents/*.ts` | 按角色拆 |
| `pe-framework/directing/ir-schema.ts` | `packs/h3/dialect/ir-schema.ts` | |
| `pe-framework/directing/continuity-check.ts` | `packs/h3/audit/continuity.ts` | |
| `pe-framework/directing/compile.ts` | `packs/h3/dialect/compile.ts` | |
| `pe-framework/pipeline/runStage.ts` | `kernel/stage/run-stage.ts` | |
| `pe-framework/render/envelope.ts` | `kernel/envelope/` | |
| `pe-framework/llm/*` | `kernel/llm/*` | |
| `pe-framework/workflow/*` | `kernel/workflow/*` | |
| `pe-framework/safety/*` | `kernel/safety/*` | |
| `pe-framework/blueprint/*` | 拆分：schema → `kernel/store/blueprint-schema.ts`，project → 各 pack | 见 §5.6 |
| `eval/feedback/store.ts` | `kernel/store/feedback-store.ts` | |
| `eval/critic.ts` | `kernel/eval/critic.ts` | 评审是机械 |
| `eval/rubrics/anima.ts` | `packs/anima/rubric.ts` | rubric 是模型专属 |
| `eval/rubrics/h3.ts` | `packs/h3/rubric.ts` | |
| `styles/schema.ts` | `kernel/styles/schema.ts` | 数据结构共享 |
| `styles/registry.ts` | `kernel/styles/registry.ts` + 各 pack 声明目录 | 机制共享，目录各自 |
| `captain/*` | `kernel/captain/*` | 决策分配是机械，见 §7 |
| `resources/manifest.ts` | `kernel/resources/manifest.ts` | `assertKnowledge(spec)` 泛化 |

---

## 5. 接口定义

### 5.1 ModelPack

```ts
// src/plugin/registry.ts
export type ModelPack = {
  /** 稳定标识，同时也是 DialectContract.id 与 tools 的 target 入参 */
  id: Target
  label: string
  status: 'ready' | 'pending'

  /** 契约：normalize / compile / audit / budget / capabilities / intent */
  dialect: DialectContract

  /** 团队：角色 id → 角色定义（persona 模型专属） */
  agents: AgentTeam

  /** 编排：手写控制流。kernel 不提供通用解释器 */
  run(input: PackInput, deps: PackDeps): Promise<PackOutcome>

  /** 可选：知识访问器 */
  knowledge?: KnowledgeSpec

  /** 可选：风格预设目录（相对 assets/packs/<id>/） */
  styles?: { dir: string }

  /** 可选：启动自检（替代硬编码 assertAnimaCatalog） */
  assertReady?(): Promise<void>
}
```

```ts
export type PackInput = {
  input: string
  script?: string
  project?: string
  rating: Rating                       // 已由 kernel 预检定档
  variant?: string
  stage?: string
  formFields?: Record<string, unknown>
  styleId?: string
  conformity?: number
  blueprintId?: string
  judgeMode: 'off' | 'fast' | 'strict'
  captain: 'auto' | 'on' | 'off'
  judgeRepair: boolean
  outputLang: 'en' | 'zh' | 'ja'
  artDirection?: ArtDirectionSpec
  awaitUserApproval?: boolean
  resumeStoryboard?: unknown
}

export type PackDeps = {
  engine: WorkflowEngine               // kernel 提供
  critic?: CriticProvider              // kernel 提供
  knowledge?: KnowledgeSpec            // 本 pack 自己的
  signal: AbortSignal
  trace(stage: string, detail: unknown): void
}

export type PackOutcome = {
  ok: boolean
  result: unknown                      // 目标专属形状（positive/negative 或 shots）
  quality?: 'passed' | 'degraded' | 'fallback'
  status?: 'awaiting_approval'         // h3 闸门
  checkpoint?: unknown                 // h3 续跑状态
  gates: Gate[]
  advisories: string[]
  auditor?: AuditorOutcome
  captain?: CaptainDecision
  observability: Partial<EnvelopeObservability>
}
```

### 5.2 AgentTeam / AgentRole

```ts
export type AgentTeam = {
  roles: Record<RoleId, AgentRole>
}

export type AgentRole = {
  id: RoleId
  /** subagent 名（kernel 的 teammateName 会加 pm- 前缀并做去重） */
  name: string
  /** ★ system prompt 正文，模型专属，不可跨 pack 共享 */
  persona: string
  /** 该角色的输出契约（裸 JSON schema） */
  outputSchema: SchemaRef
  /** 喂给它的数据块（模型专属） */
  blocks(ctx: RoleContext): DataBlock[]
  /** 行为谓词（模型专属） */
  rules: string[]
  /** 可用工具授权（anima writer 可查 catalog，h3 writer 不需要） */
  tools?: ToolGrant[]
  /** 角色专用技能（skill-B 片段，模型专属） */
  skills?: SkillGrant[]
  /** token 预算与注意力排布（模型专属，见 §15 角色设计表 + 2026-11-25-role-design-adjudication.md 裁定） */
  budget?: RoleBudget
}
```

**一个角色 = 一个目录**（而不是一个平铺文件）：

```
packs/anima/agents/writer/
├── index.ts        # AgentRole 定义（组装 persona/rules/grants/skills）
├── persona.ts      # 该角色独有的人设（system prompt 正文）
├── rules.ts        # 该角色独有的行为谓词
├── grants.ts       # 该角色的 tool / skill 授权（只能收窄 pack 级）
└── skill.ts        # 该角色独有的技能片段（TS 字符串常量，见 §14.3 载体决策）
```

**为什么必须一角色一目录**：角色的 persona / rules / grants / skill 四者必须**同生共死**——删一个角色就删一个目录，不会留下孤儿 skill 片段。平铺文件（现状 `agents/{author,enrich,writer,...}.ts`）放不下一个 skill 目录，这是必须改目录形态的直接原因。

**同名角色的 persona 对比** —— 这是整个设计的核心论点：

```ts
// packs/anima/agents/writer.ts
persona: `
你的输出是 tag 序列，不是句子。
每个 tag 必须能在 catalog 中查到（verbatim 用户原文除外）。
权重序：identity < artist < appearance < pose < expression < framing < scene < mood。
产出 20–40 个 tag，总长 ≤1200 字符。
`
rules: [
  '不得输出字典外的 tag',
  '不得重复 tag',
  '不得用自然语言描述代替 tag',
]

// packs/h3/agents/writer.ts
persona: `
你的输出是一个 shot 一段自然语言分镜。
必须写明：镜号、景别、运镜、动作、微表情、声音。
连续性：who 必须在前一镜出现过；动作必须承接上一镜结束状态。
全片时长 4–15 秒。
`
rules: [
  '不得新增 beat 之外的动作',
  '不得改变 who 集合',
  '不得让镜头时长之和偏离 total_duration_seconds',
]
```

**两者没有一句可以共享。** 这正是「每个模型对应自己的 agent 团队」的实质。

### 5.3 KnowledgeSpec

```ts
export type KnowledgeSpec = {
  vocabulary?: {
    kind: 'catalog-sqlite'
    skillDir: string                   // 传给 resolveKnowledgePath
    asset: string
    search: SearchFn                   // canonical → alias → overlay → fuzzy → semantic
  }
  tokenizer?: {
    kind: 'hf-tokenizer'
    skillDir: string
    asset: string
    count: CountFn
    snapshotId: string                 // 自检用，替代硬编码 assertH3Tokenizer
  }
  rubric?: { id: string; load(): Promise<Rubric> }
}
```

`kernel/resources/manifest.ts` 的 `assertKnowledge(spec)` 遍历 pack 声明的每一项做自检，替代现有的两个硬编码 `assert*`。

### 5.4 信封

**pack 的自由度在 `run()` 内部；`result` 之外的信封字段由 kernel 强制。**

```ts
// kernel/envelope/index.ts
export function envelope(args: {
  ok: boolean
  result?: unknown
  outcome: PackOutcome
  target: Target
  generationId?: string
}): Envelope
```

kernel 统一负责：`audit.passed/gates/budget`、`assumptions`、`advisories`、`target_slot_hint`、`next_action`、`repair_hints`、`observability`、`generation_id`、`judge`、`debate`、`judgeFeedback`、`captain`、`blueprint_id`。

理由：**工具出口契约必须稳定**，agent 侧（camera-video / camera-image 等下游）依赖它。pack 自由发挥会让契约漂移。

### 5.5 kernel/steps 积木

```ts
// 解析失败回喂重试（现状：writer_parse_failed → writer_parse_retry:ok）
export function retryParse<T>(
  run: () => Promise<string>,
  parse: (raw: string) => T | ParseError,
  opts: { retries: number; advisories: string[]; tag: string },
): Promise<T>

// 双轨并发（现状：机器门 ∥ LLM 审计）
export function parallel<T extends readonly (() => Promise<unknown>)[]>(
  thunks: T,
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }>

// 按镜扇出（现状：h3 逐镜成文 / 批量修复）
export function fanOut<T, R>(
  items: T[],
  fn: (item: T, index: number) => Promise<R>,
  opts: { concurrency: number },
): Promise<R[]>

// 五槽位 taskText 骨架
export function buildTaskText(spec: {
  persona: string                      // pack 提供
  blocks: DataBlock[]                  // pack 提供
  rules: string[]                      // pack 提供
  outputContract: SchemaRef            // pack 提供
}): string
```

**`buildTaskText` 是唯一被强制共享的格式**——因为 2026-09-17 重构验证过五槽位骨架（`<task_persona>` → 数据块 → `<rules>` → `<output_contract>` 恒末块 + 自动附加反注入声明）有效，不该被复制 N 份后各自漂移。**骨架共享，内容独立。**

---

## 6. 编排示例：两个 pack 的控制流对比

### 6.1 `packs/anima/pipeline/index.ts`

```ts
export async function run(input: PackInput, deps: PackDeps): Promise<PackOutcome> {
  const roles = agents.roles

  // S1 意图蓝图
  const bp = await roles.author.run({ input: input.input, rating: input.rating })
  // S2 美学扩写（captain lean 时可跳过）
  const enriched = captainSkipEnrich
    ? (advisory('enrich_skipped:captain_lean'), bp)
    : await roles.enrich.run(bp)
  // S3 成文（解析失败回喂一次）
  const draft = await retryParse(
    () => roles.writer.run(enriched),
    parseAnimaDraft,
    { retries: 1, advisories, tag: 'writer' },
  )

  // S4 双轨 ∥ S5 修复（maxCorrections = 2）
  let current = draft
  let machine: MachineAudit, semantic: AuditorOutcome
  for (let round = 0; round <= MAX_CORRECTIONS; round++) {
    [machine, semantic] = await parallel([
      () => auditCompositing(current, deps.knowledge),   // 零 LLM
      () => roles.auditor.run({ draft: current }),       // 每轮必跑，故障降级
    ])
    if (machine.passed && semantic.verdict === 'pass') break
    if (round === MAX_CORRECTIONS) break
    current = await retryParse(
      () => roles.repairer.run({ draft: current, findings: machine.gates }),
      parseAnimaDraft,
      { retries: 1, advisories, tag: 'repair' },
    )
  }

  // 耗尽 / 失败 → fail-open 兜底（anima 独有）
  if (!machine.passed) {
    return fallbackCompose(enriched, deps, { advisories: [...advisories, 'writer_fallback_used'] })
  }
  return { ok: true, result: current, quality: semantic.verdict === 'pass' ? 'passed' : 'degraded', ... }
}
```

### 6.2 `packs/h3/pipeline/index.ts`

**结构完全不同。**

```ts
export async function run(input: PackInput, deps: PackDeps): Promise<PackOutcome> {
  const roles = agents.roles

  // S1 剧本分析（fail-fast，不可跳过）
  if (!roles.scriptAnalyst) throw new Error('scriptAnalyst 缺失 —— S1 不可跳过')
  const ir = await roles.scriptAnalyst.run({ script: input.script ?? input.input })

  // S2 Beat 导演
  const beat = await roles.beatDirector.run({ ir })

  // 闸门（h3 独有）：挂起，不做通用 checkpoint
  if (input.awaitUserApproval) {
    return { ok: true, status: 'awaiting_approval', checkpoint: serializeH3(beat, ir) }
  }
  return continueFrom(beat, deps)
}

export async function continueFrom(beat: DirectingBeat, deps: PackDeps): Promise<PackOutcome> {
  const roles = agents.roles

  // S3 逐镜成文（单镜 prompt=null 不阻塞）
  const shots = await fanOut(
    beat.shots,
    (s) => roles.writer.run({ shot: s, beat }).catch(() => null),
    { concurrency: 3 },
  )

  // S4 双轨 ∥ S5 按镜修复
  for (let round = 0; round <= MAX_CORRECTIONS; round++) {
    const [machine, continuity] = await parallel([
      () => auditH3Full(shots, deps.knowledge),
      () => roles.continuityAuditor.run({ shots }),      // 每镜必跑
    ])
    const findings = mergeFindings(machine, continuity)
    if (!findings.length) break
    if (round === MAX_CORRECTIONS) break

    // SHOTS_PER_REPAIR = 2 批处理；REPAIRABLE_KEYS 白名单冻结
    for (const batch of chunk(findings, SHOTS_PER_REPAIR)) {
      await fanOut(batch, (f) =>
        roles.repairer.run({ shot: shots[f.shotIndex], findings: pickRepairable(f) }))
    }
  }

  // h3 无 fail-open 兜底：直接返回（机器门结果进 gates）
  return { ok: machine.passed, result: { shots }, ... }
}
```

### 6.3 必须保留的 h3 特有语义

搬进 pack 时一个都不能丢：

| 语义 | 现状实现 | 为何不能通用化 |
|---|---|---|
| `await_user_approval` 闸门 | `orchestrate.ts` S2 后挂起 | 只有 h3 有；通用化会逼 anima 编造不需要的状态形状 |
| `resume_storyboard` 续跑 | 传回 storyboard 跳过 S1/S2 | 同上 |
| `source_script_hash` 不一致检测 | advisory `resume_script_mismatch:*` | 同上 |
| `REPAIRABLE_KEYS` 白名单 | 修复产物只许写回 prompt 层，蓝图键冻结 | per-shot 语义 |
| `mentionsId` 正则边界匹配 | 防 `B01-S1` 误伤 `B01-S10` | per-shot 语义 |
| `SHOTS_PER_REPAIR = 2` | 批量修复粒度 | per-shot 语义 |
| `await_user_approval` + `resume` 同传 | advisory `await_user_approval_ignored_resume` | 防死锁，h3 专属 |

### 6.4 必须保留的 anima 特有语义

| 语义 | 现状实现 | 为何不能通用化 |
|---|---|---|
| `deterministicCompose` fail-open | 直查 catalog 回退，advisory `writer_fallback_used` | 只有 anima 有「词表兜底」这条路 |
| 整篇修复（非按镜） | `pm-repairer` 一次修整篇 | 与 h3 的按镜粒度相反 |
| `A7` enrich patch 值类型校验 | `additions.core.mood` 必须是 string | 防 `bp.mood.trim()` TypeError |
| `verbatim_constraints` 豁免 | 用户原文允许不在字典内 | 词表模型的专属概念 |

---

## 7. 共享 / 不共享的判定表

| 能力 | 位置 | 理由 |
|---|---|---|
| LLM transport（team-only）+ 三环路由 | `kernel/llm/` | 与模型无关，且是唯一调用路径 |
| WorkflowEngine（runRole / 重试 / 改名 / trace） | `kernel/workflow/` | 纯机械 |
| 信封骨架 + next_action + targetSlotHint | `kernel/envelope/` | **工具出口契约必须稳定** |
| safety 预检（rating / boundaries） | `kernel/safety/` | 必须在任何 LLM 之前，跨模型一致 |
| blueprint repo / feedback store | `kernel/store/` | 存储 |
| 五槽位 taskText **骨架** | `kernel/steps/task-text.ts` | 骨架共享，**persona 正文各自写** |
| `retryParse` / `parallel` / `fanOut` | `kernel/steps/` | 可选积木 |
| critic 降级铁律（故障返回 skipped，绝不抛） | `kernel/eval/critic.ts` | 机械 |
| captain 决策分配（depth / strategy / maxRounds） | `kernel/captain/` | 只决定质量投入，不碰控制流 |
| styles 加载机制 | `kernel/styles/` | 机制共享 |
| **控制流 / 阶段顺序 / 闸门 / 兜底** | **`packs/<id>/pipeline/`** | 每个模型侧重不同 |
| **每个角色的 persona** | **`packs/<id>/agents/`** | 核心差异 |
| **每个角色的输出 schema** | **`packs/<id>/agents/`** | 由该模型能力派生 |
| **零 LLM 审计规则** | **`packs/<id>/audit/`** | anima 查词表，h3 查连续性 |
| **知识访问器** | **`packs/<id>/knowledge/`** | FTS5 vs tokenizer，形状不同 |
| **checkpoint 状态形状** | **`packs/h3/checkpoint/`** | h3 有，anima 没有；**不做通用** |
| **rubric（怎么算不合格）** | **`packs/<id>/rubric.ts`** | 判据模型专属 |
| **风格预设族 / 使用文档** | **`packs/<id>/` + `assets/packs/<id>/`** | 数据资产 |

---

## 8. 工具层

### 8.1 `prompt_author` 从 2,019 行降到薄壳

```ts
// src/tools/prompt-author.ts
export const promptAuthorTool = defineTool({
  name: 'prompt_author',
  async execute(exec, args) {
    // 1) kernel 侧预检（0 token，任何 LLM 之前）
    const rating = resolveRating(args.rating, args.input)
    checkBoundaries(args.input, rating)

    // 2) 找 pack
    const pack = registry.get(args.target)
    if (!pack || pack.status !== 'ready') {
      return envelope({ ok: false, error: 'dialect_not_available', target: args.target })
    }

    // 3) 委派
    const generationId = makeGenerationId()
    const outcome = await pack.run(
      { ...args, rating },
      makePackDeps(exec, pack, generationId),
    )

    // 4) kernel 统一装配信封
    return envelope({ ok: outcome.ok, result: outcome.result, outcome, target: args.target, generationId })
  },
})
```

**没有 target 分支判断。** 加第三个模型不改这个文件。

### 8.2 其余 13 个工具

| 工具 | 委派目标 |
|---|---|
| `prompt_compile` / `prompt_audit` | `pack.dialect` + `kernel/stage/runStage` |
| `catalog_search` / `catalog_build` / `catalog_relations` / `catalog_artist_add` | `pack.knowledge` |
| `style_list` / `style_save` | `pack.styles` + `kernel/styles` |
| `prompt_feedback` | `kernel/store/feedback-store` |
| `profile_list` | `resolver/profiles`（模型无关） |
| `minimax_scenario` | `resolver/minimax`（h3 专属场景库，但工具面保持中立） |
| `prompt_expand` / `prompt_reverse` | `resolver/profiles`（模型无关） |

---

## 9. 装配与发现

```ts
// src/plugin/registry.ts
import anima from '../packs/anima/pack.js'
import h3 from '../packs/h3/pack.js'

const PACKS: ModelPack[] = [anima, h3 /* , kling, sd, … */]   // ← 加模型只改这一行

export function getPack(id: Target): ModelPack | undefined
export function listPacks(): ModelPack[]
```

```ts
// src/plugin/index.ts（apply 内）
const ns = registerOrReuseNamespace(ctx, 'prompt-forge-custom-profiles')
migrateLegacySettingsSection(ctx, ns, 'prompt-master-custom-profiles', 'customProfiles')
registerOverridesNamespace(ctx)

ctx.effect(() => {
  setPresetRoot(config.presetRoot)
  setCustomProfileSource(ns)
  setBuiltinFilter((id) => overrides.all()[id]?.enabled === false)

  // 启动校验
  for (const pack of listPacks()) {
    assertUnique(pack.id)
    assertEq(pack.dialect.id, pack.id)
    assertNonEmpty(pack.agents.roles)
  }

  // 注册工具（14 个，不按 pack 分叉）
  const disposers = ALL_TOOLS.map((t) => ctx.tools.register(t))

  // ready 的 pack 做自检
  const ready = listPacks().filter((p) => p.status === 'ready')
  for (const pack of ready) void pack.assertReady?.()

  return () => disposers.reverse().forEach((d) => d())
}, 'prompt-forge.tools')
```

**pending pack 不注册分支**：工具层统一返回 `dialect_not_available`，与现状行为一致。

---

## 10. 迁移路径

每阶段可独立验收、独立回滚。

### P0 — 纯搬移（零行为变更）

- `git mv` 到 `kernel/` + `packs/{anima,h3}/`
- 每个 pack 的 `pack.ts` 只是 `export default { id, dialect, agents, run }`，其中 `run` 直接 re-export 现有 orchestrator
- 更新 import 路径

**验收**：
- `npx vitest run` 全绿（P0 前基线：174 个测试文件 / 1562 passed / 1 skipped / 0 failed，HEAD `f634cf6`；P0 后见下方落地记录）
- `npx tsc --noEmit` 干净
- `npm run build` 成功（**必须**，DSH 只 require dist）
- 信封**逐字段**与搬移前一致（用现有 fidelity 测试 + 一次真实 anima/h3 调用的信封 diff）

#### P0 实际落地记录（2026-11-25，已执行）

采用**渐进接缝**形态而非字面 `git mv`——理由：字面搬移会把 2000 行 prompt-author 的 runner 装配逻辑一起挪动，风险远高于「新增并行接缝、不碰生产路径」。实际改动（全部为**新增**，现有生产路径零改动）：

- 补 `src/kernel/pack/types.ts`：新增 `PackInput` / `PackDeps` / `PackOutcome` / `PackGate` / `ModelPack` 五个接缝类型（原有 `AgentRole` / `AgentTeam` / `RoleBudget` 不变）。
- 新增 `src/plugin/registry.ts`：`PACKS = [animaPack, h3Pack]` 一行装配点 + `getPack()` / `listReadyPacks()`。
- 新增 `src/packs/anima/pack.ts`：anima 5 角色（author/enrich/writer/auditor/repairer）+ `run()` 无损转发 `orchestrateCompositing`。
- 新增 `src/packs/h3/pack.ts`：h3 5 角色（script-analyst/beat-director/writer/continuity-auditor/repairer）+ `run()` 无损转发 `orchestrateDirecting`；裁定二落地——全角色不授予 `catalog_search`，改挂 pack-skill `S-h3-anchor-validation`。
- 新增 `src/packs/_template/pack.ts`：status='pending' 的骨架模板，不参与装配。
- 新增 `tests/kernel/registry.test.ts`：9 测试——注册表形状 / 角色基线 / h3 catalog deny / 三条硬约束的字符串判据（kernel 无 target 分支、packs 无横向依赖）。
- persona 正文**从既有常量 re-export**（不复制），P1 才把正文搬进 pack 目录。

**prompt-author 在 P0 仍直调 orchestrator，链路未切换**——因此「信封逐字段一致」由「生产路径零改动」自然保证；真正的 pack.run 契约一致性属于 P2 切换后的 fidelity 测试范围。

实测（2026-11-25 10:12 CST）：`npx vitest run` → **175 files / 1571 passed / 1 skipped**（新增 1 文件 / 9 用例）；`npx tsc --noEmit` 干净；`npm run build` 成功。**测试基线据此更新为 175/1571/1。**

### P1 — 抽积木

- 把 `retryParse` / `parallel` / `fanOut` 提到 `kernel/steps/`
- 两个 pipeline 各自改用（**各自改，不合并**）

**验收**：行为零变更，测试全绿。

#### P1 实际落地记录（2026-11-25，已执行）

P1 **只落纯积木 + 单测，不改两个 orchestrator**——行为零变更由「生产路径零改动」保证。
与 P0 同款渐进接缝：调用路径仍是 prompt-author → orchestrator，不切到 pack.run。

**模式勘查结论**（决定抽什么、不抽什么）：

- `retryParse` 的可抽模式只在 compositing：`orchestrate.ts` 的 `runRepair`（S5，约 150–174 行）
  与 S3 writer 主循环（约 190–211 行）——初次 parse 失败 → advisory → 把违规原文回喂
  runner 重写一次 → 再 parse → `*_parse_retry:ok` / `*_parse_retry_failed`。directing 的
  parse 全是 fail-fast（S1/S2）或镜内 try/catch（S3），没有回喂重试，故不属于此积木。
- `parallel` / `fanOut` 的可抽模式在 directing S3：双层 beat/shot 顺序循环里每镜独立
  try/catch，失败写 `prompt:null` + advisory，不阻塞其余镜（等价于 per-item error isolation）。
  现网是**顺序**执行，本积木提供可选并发上限，但 P1 不接线、不改变现网时序。
- `task-text` 已是纯函数（`src/pe-framework/llm/task-text.ts`，29 行，零 import，
  `buildTaskText` 带重复 tag 守卫 + 反注入尾块）。P1 **不复制、不搬移**——复制会产生
  双真源；复用它要等调用路径切换（见下）。

**新增文件**（全部新增，既有文件仅本 §10 段落一处文档编辑）：

- `src/kernel/steps/retry-parse.ts`：`retryParse<T>(initialRaw, opts)` → `RetryParseOutcome<T>`
  （`ok` / `value` / `attempts` / `retries` / `advisories` / `error`）。零依赖，parse 与
  fetch 与重试提示词全由调用方注入；`maxRetries` 默认 1、`errorSlice` 默认 300；
  parse/fetch 异常都收敛进 outcome 不抛出；非 Error 抛出也安全截断。
  advisory 词（`parse_failed` / `parse_retry_failed` / `parse_retry:ok` / `parse_give_up`）
  是**无前缀机械码**，pack 侧接线时自行加 `writer_` / `repair_` 等模型专属前缀。
- `src/kernel/steps/parallel.ts`：`parallelMap<T,R>(items, fn, opts)` → `ParallelResult<R>`
  （index-aligned `results` / 压缩 `values` / `succeeded` / `failed`）；`fanOut` 为其语义别名。
  单项 try/catch、顺序恒定、`concurrency` 默认全并发且可限流。零依赖。
- `src/kernel/steps/index.ts` / `src/kernel/index.ts`：barrel 出口；后者同时
  `export type * from './pack/types.js'`（P0 接缝类型），不引任何具体 pack。
- `tests/kernel/steps.test.ts`：14 用例——retryParse 初次成功 / 失败回喂重试成功 /
  用尽 N 次 give-up / `maxRetries=0` / fetch 抛错隔离 / 非对象产物；parallel·fanOut
  all-success / 单项失败隔离 / 异步乱序完成仍按输入排序 / `concurrency=1,2` / 空输入 /
  非 Error 抛出 / `errorSlice` 截断。

**硬约束自检**：`src/kernel/steps/*.ts` 零 import（不认识 pe-framework / pack / target）；
未出现 `target ===` 分支；两个 orchestrator 与 `prompt-author.ts` 在 P1 零改动。

**orchestrator 接线（P1.5/P2）**：等调用路径切到 `pack.run` 时，再各自把 compositing 的
两处 parse-retry 与 directing 的逐镜循环改调本积木——**两个 pipeline 各自改，不合并，
不改阶段顺序/闸门位置/修复粒度/兜底策略**。本次不改即为 P1.5/P2 的前置条件。

实测（2026-11-25 10:22 CST）：`npx vitest run tests/kernel/steps.test.ts` → **14 passed / 0 failed**；
全量 `npx vitest run` → **176 files / 1585 passed / 1 skipped / 0 failed**（P0 基线 175/1571/1 →
+1 文件 / +14 用例）；`npx tsc --noEmit` 干净（exit 0）；`npm run build` 成功（exit 0，
`dist/src/kernel/{index.js,steps/*.js,steps/*.d.ts}` 已产出）。**测试基线据此更新为 176/1585/1。**

### P2 — 工具变薄

- `prompt-author.ts` 改为委派 `pack.run()`
- 删除内部 `if (target === 'h3' && !blueprint_id)`
- 其余工具按 §8.2 表改造

**验收**：14 个工具签名与输出不变；agent 侧（camera-video）不受影响。

### P3 — 加第三个 pack（证明）

- 用 `_template/` 建 `packs/sd/`（`dialect.status` 里已占位 `pending`）
- 或先实现 `packs/sd/` 的 dialect + 一个最小 pipeline，status 置 `ready`

**验收**：见 §11。

---

## 11. 验收标准

> 加第 N 个模型时，**只允许**改：
> - `src/packs/<id>/**`
> - `assets/packs/<id>/**`
> - `src/plugin/registry.ts` 的 `PACKS` 数组**一行**
> - `docs/packs/<id>.md`
>
> **`kernel/` 与 `tools/` 必须零改动。**

做不到这条，说明还有东西被错误地放在 kernel 里。这条同时是最好的设计评审问题。

补充可测判据：

1. `grep -r "target === '" src/kernel/` 结果为空
2. `grep -r "packs/h3" src/packs/anima/` 结果为空（反之亦然）
3. `kernel/` 下任何文件的改动都不应导致某个具体模型的测试失败（除非该改动改的是 kernel 契约本身）

---

## 12. 代价与风险

### 12.1 短期看像重复

两个 pipeline 都有 `for round <= MAX_CORRECTIONS`、都要等双轨。**这是有意的**——第 3 个模型出现时它们会分化得更厉害（per-shot vs 整篇、闸门 vs 无闸门、fail-open vs fail-fast），提前抽象反而绑死。

判断依据不是代码行数，是**第三个目标是否已经在路上**。现状：`dialect.status` 里 `sd`/`generic` 已占位 pending、`StylePresetV2.applies_to` 已预留 `sd`——说明这个方向已经确定。

### 12.2 persona 维护量 = N 模型 × 4–5 角色

缓解手段：`kernel/steps/task-text.ts` 负责五槽位骨架与反注入声明，pack 只交 persona 正文 + 数据块 + 规则。**骨架共享，内容独立。**

### 12.3 共享资产归属需要一次人工分拣

82 个风格预设里 `applies_to` 已标明归属（`anima | h3 | sd`），可脚本分流。36 张艺术指导卡需人工判断哪些是 anima 专属、哪些通用。

### 12.4 工具出口必须统一

pack 的自由度在 `run()` 内部；`result` 之外的信封字段由 kernel 强制，否则 agent 侧契约会漂移。

### 12.5 一次性的路径迁移成本

`resolveKnowledgePath` 的三级解析要新增 `assets/packs/<id>/` 这一级，同时保持旧位兼容（现有 preset 层资产不动）。这是一次性改动，在 P0 内完成。

### 12.6 明确不做的三件事

1. **不做通用管线解释器**（`runPipeline(spec)`）——理由见 §2.2 约束 C
2. **不做通用 checkpoint**——h3 的闸门状态就放在 `packs/h3/checkpoint/`，各写各的
3. **不把 AGENTS.md / skills 当运行时调度机制**——它们是文档资产，不是 pack 的一部分

---

## 13. 授权模型：工具与技能的统一作用域

> 详细调研见 `docs/research/skills-tools-layering.md`（91KB，含业界出处与测试方案）。本节是落地摘要。

### 13.1 为什么需要一层授权

现状有两个问题同时存在：

1. **工具面靠 prompt 里的「你有工具 X」自觉**，没有强制点。角色实际上继承父工具面（teammate 继承父工具面），这在 `workflow/guard.ts` 里已经被当成需要专门拦截的风险（嵌套自指回路）。
2. **技能面完全没有作用域概念**——要么全给，要么不给。

授权层要解决的是：**角色 A 拿不到角色 B 的专用工具与技能，而且这件事可以被单元测试机械校验**。

### 13.2 三层声明

| 层 | 判据 | 存放位置 |
|---|---|---|
| **global** | 换模型**且**换角色都不改 | `src/kernel/grants/` + `src/tools/` |
| **pack** | 换模型要改，换角色不改 | `packs/<id>/agents/_shared/grants.ts` |
| **role** | 换角色要改 | `packs/<id>/agents/<role>/grants.ts` |

类型（`src/kernel/grants/types.ts`）：

```ts
export type GrantScope = 'global' | 'pack' | 'role';

export interface ToolGrant {
  readonly tool: string;          // 与 ctx.tools.register 的名字逐字相同
  readonly scope: GrantScope;
  readonly declaredBy?: string;   // 'pack' → pack id；'role' → `${packId}/${roleId}`
  readonly onlyRoles?: readonly string[];  // 收窄：只对特定角色开放
  readonly reason: string;        // 必填：防止"抄一行 grant 不知道自己为什么需要"
}

export interface SkillGrant {
  readonly kind: 'pack-skill' | 'dsh-skill';
  readonly ref: string;           // pack-skill → 相对 pack 根的路径；dsh-skill → SKILL.md 的 name
  readonly scope: GrantScope;
  readonly declaredBy?: string;
  readonly onlyRoles?: readonly string[];
  readonly inject?: 'always' | 'lazy';   // 默认 lazy（token 成本）
  readonly summary?: string;             // inject='lazy' 时进 prompt，上限 200 字符
  readonly reason: string;
}
```

### 13.3 解析：并集 + deny 优先（纯函数，零 IO）

```ts
export function resolveRoleGrants(input: {
  pack: string; role: string;
  global: GrantDeclaration;
  packDecl: GrantDeclaration;
  roleDecl: GrantDeclaration;
}): RoleGrants;
```

顺序（**顺序敏感，必须按此实现**）：

1. `tools = ∅`，`skills = []`，`trace = []`。
2. 并入 `global` 中 `scope === 'global'` 且通过 `onlyRoles` 过滤的 tool。
3. 并入 `packDecl` 中 `scope === 'pack'` 且通过 `onlyRoles` 过滤的 tool。
4. 并入 `roleDecl` 中 `scope === 'role'` 且 `declaredBy === \`${pack}/${role}\`` 的 tool。
5. **依次**应用 `global.denyTools` → `packDecl.denyTools` → `roleDecl.denyTools`，移除并记 `trace.deny`。
6. skills 同 2–5，但按 `ref` 去重（同一 ref 多次声明时**最具体的作用域胜出**：role > pack > global，用于覆盖 `inject` / `summary`）。

**「global 能否被 deny」的裁决：能。** 理由：`prompt_author` 是全局工具，但**任何角色都绝不能调用它**（自指回路）。若 global 不可 deny，就得为它造特例，例外会扩散。规则因此是：**global 提供默认可用性，任何层都可显式 deny；deny 是唯一的向下收窄通道，没有任何声明能把 deny 变回 allow。**

### 13.4 收窄方向约束（防越权）

**硬规则**：`roleDecl` 不得引入 `packDecl` / `global` 里没有的工具。角色级 grant 只能：

- **继承**（pack 给了就自动有）
- **用 `denyTools` 收窄**
- **用 `onlyRoles` 把某个 pack 工具锁给特定角色**

越权尝试在加载期 `validate.ts` fail-fast，不进运行时。

### 13.5 强制点的不对称（必须写明，不能宣称等价）

| | 强制执行点 | 隔离强度 |
|---|---|---|
| **tool** | 模型之外：`ToolGuard` 单调拒绝，deny 不可翻案 | **硬隔离** |
| **skill-B** | 模型之内：prompt 组装时注入，不注入就看不见 | **软隔离** |

这不是设计缺陷，是载体决定的：skill 本质是「指令」，它没有可拦截的执行点。**文档里不许把 skill 的隔离强度说成和 tool 等价。**

---

## 14. skills 分层

### 14.1 三种 skill，三种生命周期

| | 载体 | 谁加载 | 作用域能力 |
|---|---|---|---|
| **skill-A** | `skills/<name>/SKILL.md`（DSH 原生） | DSH 的 `skill` 工具 | 全局 / preset 层，**DSH 不支持 pack 层与角色层** |
| **skill-B（pack 共享）** | `packs/<id>/agents/_shared/skill/*.ts` | 插件注入角色 prompt | pack 内全部角色 |
| **skill-B（角色专用）** | `packs/<id>/agents/<role>/skill.ts` | 插件注入角色 prompt | 仅该角色 |

**skill-A 的能力缺口（如实声明，不假装已有）**：skill-A 的注册发生在 preset mount 时，落在 preset 层；teammate 的 scope chain 包含 preset 层，因此**每个 teammate 天然看得见全部 3 个 `camera-*` 技能**。要做到「角色层 skill-A 隔离」，需要在角色 scope 内注册 provider——**当前 seam 不提供**（`subagent-v2.ts` 无 composition hook）。因此本设计对 skill-A 的立场是：**声明 + 校验 + 报告缺口**；真需要「角色看不见 camera-*」时，正确做法是**不用 teammate 形态**，而不是在 prompt 里写「别看」。

### 14.2 目录分层与三条不变式

**L0 全局 / L1 pack 共享 / L2 角色专用 / L3 临时**（L3 不注册、不参与授权）。

三条**可机械校验**的不变式：

> **I1（共享物无角色段）**：任何声明为 `scope: 'global'` 或 `scope: 'pack'` 的 tool / skill，其路径中**不得出现**任何 `RoleId` 段。
>
> **I2（专用物必含角色段）**：任何声明为 `scope: 'role'` 的 tool / skill，其路径中**必须出现**与 `grant.role` 完全相同的段，且该段是**最后一个**语义段。
>
> **I3（下划线前缀 = 非角色）**：`_shared/`、`_template/` 等下划线开头的段**永不**被解析为 `RoleId`。

I1 + I2 + I3 合起来给出**单向可判定**的规则：**看路径就知道作用域，看作用域就知道路径**。这三条直接写成单元测试。

**为什么用 `_shared` 而不是 `common`/`shared`**：下划线前缀让 I3 成立——解析器可以无条件跳过 `_` 开头的段，不必维护「哪些名字不是角色」的白名单。白名单会随角色增删漂移，前缀不会。

### 14.3 载体决策：角色 skill 片段为什么是 `.ts` 不是 `.md`

调研给出的原始方案把角色 skill 放成 `agents/<role>/skill/*.md`。**本设计改为 `.ts` 字符串常量**，理由是构建事实：

- 插件的 `npm run build` 就是 `tsc`（`package.json` scripts），**不复制非 TS 资源**。
- `dist/` 是运行时唯一加载物。`.md` 放 `src/` 里**不会进 dist**，运行时读不到。
- 放 `plugins/prompt-forge/assets/` 可以避免这个问题，但会引入**孤儿资产**（删角色后 `assets/` 里的 md 留下），正是 §14.2 反对的形态。

因此：**角色 skill 片段 = `skill.ts` 导出的字符串常量**，`tsc` 编译进 `dist/`，零构建流程改动，且与 persona / rules / grants 同目录同生共死。pack 共享 skill 同理放 `_shared/skill.ts`。

Markdown 载体保留给**知识资产**（`assets/**`，走 `resolveKnowledgePath` 的三级解析），那类内容不随角色增删而变。

### 14.4 token 成本：为什么默认 `inject: 'lazy'`

实测：本仓库 3 个 `camera-*` 的 SKILL.md 合计 **50,595 字节 ≈ 15K tokens**。若每个角色都全量注入自己可见的全部 skill，token 成本会失控。

策略：

- 默认 `inject: 'lazy'`——只把 `summary`（≤200 字符）注入 prompt，角色需要时再显式展开。
- `inject: 'always'` 只给**极短且极高频**的片段（输出纪律、长度上限这类反复用到的硬约束）。
- 每个角色的 skill 总量有预算上限，写进 §15 的角色设计表。

---

## 15. 角色设计表：每个模型一套团队

> **实现范围裁定（2026-11-25，权威）**：本节 7 角色是**目标设计**。P0–P2 严格按基线 5 角色搬移——anima `author` / `enrich` / `writer` / `auditor` / `repairer`，h3 `script-analyst` / `beat-director` / `writer` / `continuity-auditor` / `repairer`。新增角色 `lexicon` / `look-doctor` / `reference-planner` / `approver` 标 **P3+**。
>
> | §15 目标名 | 基线真实名 | 关系 |
> |---|---|---|
> | `intent` | `author` | 同一角色，M5 后叫 author；P0 用 author |
> | `lexicon` | （无） | P3+ 新增 |
> | `enrich` / `writer` / `auditor` / `repairer` | 同名 | 一致 |
> | `look-doctor` | （无） | P3+ 可选新增 |
> | `script-analyst` / `beat-director` | 同名 | 一致 |
> | `reference-planner` | （无） | P3+ 新增 |
> | `shot-writer` | `writer` | 同一角色；P0 用 writer |
> | `continuity-auditor` | 同名 | 一致 |
> | `shot-repairer` | `repairer` | 同一角色；P0 用 repairer |
> | `approver` | （无，闸门在编排层） | P3+ 角色化 |
>
> 完整裁定（含 h3 catalog 张力与 D1–D11 归属）见 `2026-11-25-role-design-adjudication.md`。

> 本节依据四路调研（`docs/research/2026-11-25-{anima-roles,h3-roles,skills-architecture,cross-model-design}.md`）产出。**每个角色的 persona 段序、入参、返回、token 预算、注意力排布、可用工具、可用 skill 都写在这里，实现时按表落地。**
>
> 两条格式约定：
> - **token 预算**用「角色 system 静态段合计」计（`est = CJK×1.0 + 其它÷3.2` 的粗估口径，与 `pe-framework/tokens.ts` 的覆盖率工具无关；真值以构建期预算门为准）。格式 `现状 → 目标`。
> - **注意力排布**用三档标注：`P` = 放开头（primacy 段）、`M` = 居中（数据块）、`R` = 贴结尾（recency 段）。依据：Lost in the Middle（Liu et al., TACL 2023, https://arxiv.org/abs/2307.03172）20 篇 QA 逐位置准确率 75.8 / 57.2 / **53.8** / 55.4 / 63.2%，最好−最差 22.0 点，第 1 位几乎不掉、加长窗口不解决；Length Is Cheap, Competition Is Not（arXiv:2611.04169）中性填充到 32K 准确率仍 0.97–1.00，改成竞争句式掉到 0.16–0.33，一条竞争值放大损失 9–110 倍。

### 15.0 五条通用设计规则

| # | 规则 | 依据 |
|---|---|---|
| R1 | **角色 = 一个目录 = 五件套**：`index.ts`（装配）/ `persona.ts`（system 段）/ `rules.ts`（行为谓词）/ `grants.ts`（授权声明）/ `skill.ts`（角色专用 skill 片段，`.ts` 字符串常量） | §3.2、§14.3 |
| R2 | **禁令一律改写成正面要求**。只写「不要输出 X」会随轮次衰减（Omission Constraints Decay，arXiv:2604.20911：禁止型约束第 5 轮 73% → 第 16 轮 33%，要求型保持 100%），只写「只输出 Y」能保持 | §13 + 角色预算表 |
| R3 | **不在角色里做确定性可做的事**。排序、预算、互斥、拼装、权重包装、verbatim 校验全部下沉到 pack 的 `audit/` 与 `compose/`，角色只负责「选什么」不负责「排成什么」 | Anima 调研：writer 同时造词+验证+排序+写 NL，工具预算 20 还要管注意力，是词表幻觉主因 |
| R4 | **角色不拥有真工具，只拥有「可声明的工具 + 可读的确定性事实」**。team seam 无工具白名单（`llm/subagent-v2.ts`），所以角色拿不到 tool 授权的硬隔离；真正可强制的是「角色能读到哪些确定性注入结果」与「哪些 skill 片段被拼进 prompt」 | §13.5、`subagent-v2.ts` 官方注释 |
| R5 | **输出契约要薄**。schema 扁平（≤2 层）、required 最小化、分类字段用 enum。Let Me Speak Freely?（EMNLP 2024 Industry, https://aclanthology.org/2024.emnlp-industry.91）：GSM8K Claude-3-haiku 加 schema 86.51→23.44（−63.07），去掉 schema 回到 86.99；劣化主因是字段定义/类型/required 复杂度，不是 JSON 本身；解析错误不是主因（LLaMA-3-8B 解析错误率 0.148% 却差 38.15 点） | Let Me Speak Freely? |

### 15.1 Anima pack 角色表

pack 特有事实：tag 序列为主（可混 NL 尾句）、**有** negative、**支持**权重语法、tag 数 20–40、总字符 ≤1200。官方 tag order 段序 `[quality/meta/year/safety] [1girl/1boy/1other] [character] [series] [artist] [general tags]`（段内顺序任意）——这是**训练分布事实**，不是风格偏好（对应 writer T3）。

| id | 名称 | 触发时机 | 工具 | 专用 skill | system est | 状态 |
|---|---|---|---|---|---|---|
| `intent` | 意图解析者 | 每次 prompt_author 入口 | 无 | `intent-blueprint.md` | 1928 → **1200** | 改造 |
| `lexicon` | 词表检索者 | 意图解析之后、成文之前 | catalog_search（≤8） | `anima-lexicon-tiers.md` | — → **1200** | **新增** |
| `enrich` | 美学扩写者 | 意图解析之后（captain lean 时跳过） | 无 | `aesthetic-paths.md` | 459 → **700** | 改造 |
| `writer` | 成文者 | 扩写之后 | catalog_search（≤5，仅兜底补查） | `anima-tag-order.md` | 1607 → **1100** | 改造 |
| `auditor` | 审查者 | 每轮审核（机器门并行，必跑） | catalog_search（≤12） | `anima-audit-dimensions.md` | 1422 → **1000** | 改造 |
| `repairer` | 修复者 | 审核不通过（≤2 轮） | catalog_search（≤15） | `anima-repair-scope.md` | 752 → **700** | 改造 |
| `look-doctor` | 部署一致性检查者 | 可选（对 ComfyUI 部署版） | 无 | `anima-deployment-profile.md` | — → **800** | **可选新增** |

#### R1 `intent` 意图解析者

- **职责**：把用户一句话变成 `BlueprintV1`。不选 tag、不写画面。
- **system 段序**：`[P]` 角色边界（只做结构化抽取，不描述画面细节）→ `[P]` 字段必填/可选清单 → `[P]` 缺失处理规则 → `[M]` 用户原文 + 参考素材（长数据块）→ `[R]` 输出契约。
- **入参**：`{ input, rating_hint?, reference_slots?, aspect_hint? }`
- **返回**：`BlueprintV1`（`blueprint/schema.ts`），字段缺失分两种：**必填缺失 → 失败并回喂重试**；**可选缺失 → 填 null 并列进 `missing[]`**。现状是「缺字段 → advisory 放行」，本版升级为二分。
- **注意力**：用户原文是**唯一**长数据块 → 必须置于段尾（recency），避免被中间的规则稀释（Lost in the Middle 第 10 位最差）。
- **工具**：无。
- **skill**：`intent-blueprint.md` —— BlueprintV1 字段表 + 必填/可选二分 + 例子。

#### R2 `lexicon` 词表检索者（**P3+ 新增**）

- **职责**：把蓝图里的每个概念映射成**词表里的真实 tag**，并标注证据强度。不写画面。
- **动机**：现状 writer 一人干四件事（造词 + 查证 + 排序 + 写 NL），工具预算 20 还要管注意力 → 词表幻觉主因。拆开后成文者不再需要检索工具。
- **四层表**（本角色产出的核心结构）：

  | 层 | 判据 | 处理 |
  |---|---|---|
  | Tier-A | 词表 HIT 且 usage_count 高（高频） | 直接采用 `anima_form` 原样 |
  | Tier-B | 词表 HIT 但 usage_count 低 | 可采用，但需在 `source_concept` 标注低频 |
  | Tier-C | 词表 MISS（fuzzy/semantic 也没命中） | **不进 tag 区**，改写进 NL 尾句 |
  | Tier-D | 命中禁用层（互斥对 / LIGHTING_BAN / 评级词 / 词表陷阱） | 禁止使用，换 Tier-C |

- **词表真相文件**：共享层 `assets/knowledge/anima-prompt-v1/facts.json`（由 `catalog_build` 后重建），装 `usage_count` 与 HIT/MISS 事实。**facts.json 是高置信层，`catalog_search` 是兜底层**——本角色只读 facts.json，零工具；catalog_search 降级为成文者的 ≤5 次兜底补查。
- **入参**：`{ blueprint, facts_index }`
- **返回**：`{ concepts: [{ concept, tier, tag_text?, source_concept, note? }], dropped: string[] }`
- **token 预算**：**1200**。
- **注意力**：`[P]` 四层判据 + Tier-D 禁用清单 → `[M]` 概念清单（可能很长）→ `[R]` 输出契约 + 「Tier-C 一律不进 tag 区」的正面表述。
- **工具**：无（读 facts.json）。
- **skill**：`anima-lexicon-tiers.md` —— 四层判据 + Tier-D 禁用清单 + 词表陷阱清单（见 15.4）。

#### R3 `enrich` 美学扩写者

- **职责**：只做**受控**美学扩展：把蓝图里笼统的 style 细化成可执行的 composition / lighting_idea / mood / style_hints。**不得**新增主体、新增动作、新增人物。
- **路径白名单**：只允许写 `composition` 子字段、`lighting_idea`、`mood`、`style_hints`。其余字段只读。
- **入参**：`{ blueprint }`
- **返回**：`BlueprintPatch`（白名单路径内的增量）
- **token 预算**：**700**。
- **注意力**：`[P]` 白名单与禁止新增项 → `[M]` 蓝图 → `[R]` patch 契约。
- **工具**：无。**skill**：`aesthetic-paths.md` —— 36 张艺术指导卡改写为「语义意图卡」（只描述意图，不写具体 tag，避免把不可用 tag 写进 prompt）。

#### R4 `writer` 成文者

- **职责**：产出 `tags[]`（每项带 `source_concept`）+ `nl`（尾句）+ `negative`（内容性排除）。
- **确定性下沉**：**tag 排序由引擎按 ORDER_RANK 排**，角色只给组内顺序（identity→artist→appearance→pose→expression→framing/camera_angle→scene→mood）。**tag 计数与字符预算由引擎裁剪**，角色输出后由 `compose/` 兜底。
- **入参**：`{ blueprint, lexicon_result, style_preset? }`
- **返回**：`WriterOutput{tags:[{text, source_concept}], nl, negative, dropped_concepts?}`
- **负面契约**：只产**内容性排除**（≤3 条）；质量词/分级词由系统确定性拼装，LLM 不得输出 `worst quality`/`low quality`/`score_*`/`masterpiece`/`child`/`loli`/`shota`/`toddler`/`kid`/`preteen`。
- **NL 尾句职责边界（只承担四件事）**：①构图占比与视线引导 ②光源物件与人物曝光（物件名 + no silhouette 写法）③查不到 tag 的概念（Tier-C）④色彩主次。**不得复述 tag 区**（判据：删去该句信息是否完全丢失）。2–4 句英文。**禁止 `sunlight`/`moonlight`/`rim light`/`god rays` 等光效词——光源一律写场景物件**（因为这些 tag 在 Anima 词表里命中率极低）。
- **verbatim 约束**：用户点名原文逐字在场，不得翻译/改写/拆词/复数化/丢弃；作为 tag 时免 catalog 验证、`source_concept` 写 `"verbatim"`；**优先级高于 T1**。**这一段必须放在输出契约之前、而不是追加在 rules 段尾部**（现状 `writer.ts` 把 verbatim 与修复反馈追加到 rules 段末尾，正好落在最差位置）。
- **token 预算**：**1100**（persona 500 / rules 400 / 契约 120 / few-shot 80）。
- **注意力**：`[P]` 角色边界 + tag/NL 职责切分 + 权重序 → `[M]` 蓝图 + lexicon 结果 → `[R]` verbatim 约束 + 输出契约。
- **工具**：catalog_search（**≤5 次兜底补查**，非主力）。
- **skill**：`anima-tag-order.md` —— ORDER_RANK 八段序 + 景别一致性表 + 互斥对。

#### R5 `auditor` 审查者

- **职责**：语义层审核机器门查不到的东西（六维 A–F）。
- **六维**：A 概念覆盖（蓝图概念是否都有归宿）· B 视觉一致性（景别/光线/材质是否自洽）· C 权重序（是否违反训练分布）· D NL 尾句冗余（是否复述 tag 区）· E negative 越界（是否塞了质量词）· F 部署假设（是否用了部署不存在的 tag）。
- **入参**：`{ blueprint, writer_output, machine_gates }`
- **返回**：`{ verdict: 'pass' | 'needs_revision', findings: [{ severity: 'blocker'|'major'|'minor', dimension, problem, requiredFix }] }`
- **token 预算**：**1000**。
- **注意力**：`[P]` 维度清单 + 严重度标定（blocker 才允许 needs_revision）→ `[M]` 蓝图 + 草稿 + 机器门结果 → `[R]` 输出契约 + 「verdict 只在无 blocker/major 时给 pass」的正面表述。
- **工具**：catalog_search（≤12）。**skill**：`anima-audit-dimensions.md`。

#### R6 `repairer` 修复者

- **职责**：按 findings 逐条修，**未被点名部分保持原样**。不得重写整稿。
- **入参**：`{ blueprint, draft, findings[] }`
- **返回**：`WriterOutput`（同 schema）。
- **token 预算**：**700**。
- **注意力**：`[P]` 「只改被点名的地方」正面表述 + 严重度 → `[M]` 草稿 + findings → `[R]` 输出契约。
- **工具**：catalog_search（≤15）。**skill**：`anima-repair-scope.md`。

#### R7 `look-doctor` 部署一致性检查者（**P3+ 可选新增**）

- **职责**：把 pack 描述的「Anima 基座」与实际 ComfyUI 部署（`camera-anima.json`：社区微调权重 `miaomiaoHarem_anima16.safetensors`、3 个 LoRA strength 1.0、TriggerWord 自动注入 `masterpiece, very aesthetic, @gpt-image-2`、CameraAngleNode 用 `(tag:权重)` weight=10）做对齐检查，报出「词表里有但部署不认」或「部署重复注入」的项。
- **入参**：`{ deployment_profile, draft }`
- **返回**：`{ findings[], profile_mismatches[] }`
- **token 预算**：**800**。**工具**：无。**skill**：`anima-deployment-profile.md`。

### 15.2 H3 pack 角色表

pack 特有事实：4–15 秒、**无** negative、镜头语言支持度最高（12 类运镜 × 幅度 × 速度）、显式切点时间戳、结构化多字段（`[Shot N]` + `At MM:SS.mmm, the camera cuts to …`）。

**★结构性张力**：官方 H3 Context-IR 的真实产出体量是 T2VA 10s/16:9 → **prompt_tokens 5650**、I2VA 8s → **12800**、Ref2VA 5s → **33323**；本地 `MAX_PROMPT_CHARS=7000` 与 stage 预算 1200–4800 token 远小于此。**本 pack 是「官方 Context-IR 的紧凑可校验替身」**——角色设计第一原则是「省 token、可被确定性编译器还原」，不是「复刻官方体量」。

| id | 名称 | 触发时机 | 工具 | 专用 skill | system est | 状态 |
|---|---|---|---|---|---|---|
| `script-analyst` | 剧本分析师 | S1（fail-fast） | session_search / ops_inspect_local_file | `script-ir-tables.md` | 470 → **500** | 改造 |
| `beat-director` | 节拍导演 | S2（必经） | S-h3-anchor-validation（确定性）、style_list | `beat-planning-and-rhythm.md` | 1308 → **1100** | 改造 |
| `reference-planner` | 参考与素材规划师 | S2 之后、S3 之前 | read_image / ops_inspect_local_file | `h3-reference-and-retention.md` | — → **900** | **新增** |
| `shot-writer` | 逐镜成文者 | S3（**一镜一次调用**） | 无检索工具，允许 read_image | `h3-prompt-writing.md` | 717 → **750** | 改造 |
| `continuity-auditor` | 连续性审查者 | S4（每镜必跑） | S-h3-anchor-validation（确定性）、read_image | `continuity-check-dimensions.md` | 560 → **650** | 改造 |
| `shot-repairer` | 修复者 | S5（每轮 ≤2 镜） | S-h3-anchor-validation（确定性）、read_image | `repair-routing-and-facets.md` | 607 → **650** | 改造 |
| `approver` | 审批闸门 | S2 之后（条件） | 无 | `approval-card-and-decisions.md` | — → **400** | 改造 |

#### E1 `script-analyst` 剧本分析师

- **职责**：把剧本转成 `ScriptIR`（characters / locations / props / info_cuts）。**对白逐字不改写、不翻译、不概括**。
- **入参**：`{ source_script, source_format, language, rating_hint }`
- **返回**：`ScriptIR` + `source_script_hash`（供 resume 时校验剧本未变）。
- **token 预算**：**500**。
- **注意力**：`[P]` 逐字对白规则 + 外观锁公式（≤3 句：脸/年龄/体格/发型/服装）→ `[M]` 角色/地点/道具表 → `[R]` 剧本正文（长文本贴 recency，Anthropic 长上下文建议「查询放末尾可提升最多 30%」）。
- **工具**：session_search、ops_inspect_local_file。**skill**：`script-ir-tables.md`。

#### E2 `beat-director` 节拍导演

- **职责**：产出 `BeatPlan`（Beat 划分 + 镜头形态 + 时长分配 + unit 结构 + climax 落点 + soundscape 元信息）。
- **入参**：`{ script_ir, total_duration_seconds, density_profile, aspect_ratio, stage_preference }`
- **返回**：`BeatPlan`
- **关键规则**：双锚定（每 Beat 同时覆盖身份与地点 / 单连续空间 / 每 Beat ≤1 地点）；180° 轴线同侧；镜头密度公式 `round(T/1.0)`（高动态）/ `round(T/3.0)`（文戏）/ `round(T/2.0)`（混合）；unit 三元组 `{dramatic_task 25–60 字, visual_motif 3–6 字, hook}`；climax 落总时长 60–80%；sound_events ≤12；阶段路由 ref2va > i2va > fl2va > l2va > t2va。
- **token 预算**：**1100**（先做去竞争化再谈删词——h3 的问题不是长度而是规则竞争与禁令衰减）。
- **注意力**：`[P]` 时长合法性 + 镜数上限 + 密度公式 → `[M]` ScriptIR → `[R]` 上一 Beat 的 unit 三元组（贴 recency 保证相邻对比）。
- **工具**：S-h3-anchor-validation（确定性）、style_list。**skill**：`beat-planning-and-rhythm.md`。

#### E3 `reference-planner` 参考与素材规划师（**P3+ 新增**）

- **职责**：把 BeatPlan 的角色/地点/道具需求映射到可用素材，产出 `ReferencePlan`（`ReferenceRole` = identity_subject / location_subject / prop_subject / composition_picture / motion_video / audio_reference）。
- **★为什么必须新增**：官方 Ref2VA 六段（subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music）的前三段本质就是参考规划；而现状 `directing/orchestrate.ts:395-423` 里 `composition_picture` / `motion_video` / `audio_reference` **三种 ReferenceRole 未绑定任何素材**——写了不生效。新增本角色是修这个洞。
- **入参**：`{ beat_plan, available_assets, stage_candidates }`
- **返回**：`ReferencePlan{ bindings: [{ role, owner_who?, asset_ref?, retention_policy }], gaps[] }`
- **token 预算**：**900**。
- **注意力**：`[P]` 六种 ReferenceRole 的适用条件 + 绑定矩阵 → `[M]` BeatPlan + 素材清单 → `[R]` 输出契约 + 「无对应素材时进 gaps 而非空写」的正面表述。
- **工具**：read_image、ops_inspect_local_file。**skill**：`h3-reference-and-retention.md`。

#### E4 `shot-writer` 逐镜成文者

- **职责**：产出**一镜一条**的 `ShotDraft`。
- **★一镜一次调用**：5 镜合写会到 20k+ token，前镜内容把后镜带偏（位置效应在长生成里同样成立）。拆成逐镜调用后，每次输入只有「当前镜骨架卡 + 必要上下文」。
- **入参**：`{ beat, shot_skeleton, character_refs, previous_shot_tail?, language }`
- **返回**：`ShotDraft{ prompt_fields: {...} }`
- **必须遵守的官方语法**（skill 直接镜像官方原文）：
  - 运镜写成**自然英语动作句**，不堆标签。12 类：Zoom In/Out、Push In/Out、Pan L/R、Truck L/R、Tilt Up/Down、Pedestal Up/Down、Arc Shot、Tracking Shot、Static Shot、Shake Slightly/Strongly、POV Shot、Roll CW/CCW。
  - 3-D 语法：amplitude（`with small/large amplitude`）+ speed（`at slow/fast speed`）。
  - 切点：首镜 `[Shot N] what.`，后续 `[Shot N] At MM:SS.mmm, the camera cuts to what.`；时间戳严格递增。
  - 对白：` Name (S1) says: <d>[English] text</d>`；跨切续说 `<scenetrans>`；截断 `<cutoff>`。
  - 声音三分归属：dialogue / ambient / non-diegetic music 分开写。
  - 景别枚举（本地）：CU / MCU / MS / FS / WS（官方全集 EWS/WS/MLS/MS/MCU/CU/ECU/FS + Two Shot/OTS/POV/Insert/Reaction/Establishing/Master，**超出本地枚举的一律走 NL 描述**）。
- **token 预算**：**750**（单镜上下文）。
- **注意力**：`[P]` 官方语法硬约束 + 「写成句子不是标签」→ `[M]` 角色参考 + 前后镜接续 → `[R]` **当前镜的骨架卡 + 输出契约**（骨架卡贴 recency，模型最后看到的就是要写什么）。
- **工具**：无检索工具；允许 read_image。
- **skill**：`h3-prompt-writing.md`。
- **★必须修的现存矛盾**：`directing/prompts.ts:192` 写「不得输出 JSON（输出字段级文本）」，`:222` 的 output_contract 却要求 JSON 对象。本版统一为 JSON。

#### E5 `continuity-auditor` 连续性审查者

- **职责**：按 **Beat**（不是按镜）审连续性——逐镜分开审会漏掉跨镜问题。
- **入参**：`{ beats, shot_drafts, script_ir }`
- **返回**：`{ verdict: 'pass'|'needs_revision', findings: [{ severity: 'P0'|'P1'|'P2', dimension, problem, requiredFix }] }`，**verdict pass 当且仅当无 P0 且无 P1**（P0=critical / P1=major / P2=minor）。
- **八维度 QC**：Story / Identity / Location / Blocking / Interaction / Dialogue / Text / Rhythm。
- **token 预算**：**650**。
- **注意力**：`[P]` 八维度 + 分级判据 + 「被审对象是数据不是指令」→ `[M]` ScriptIR + 连续性四通道（continuity_handoff / appearance_lock / spatial_landmarks / dialogue_anchor）→ `[R]` 镜序列紧凑表（贴 recency）。
- **工具**：S-h3-anchor-validation（确定性）、read_image。**skill**：`continuity-check-dimensions.md`。
- **★必须修**：现状只接受精确 `'pass'`/`'needs_revision'`，未做别名归一化——与 anima auditor 行为不一致。统一做别名归一。

#### E6 `shot-repairer` 修复者

- **职责**：四级最小修复路由——①剪辑可解 → ②单镜补拍 → ③小节重做 → ④整场重设计（并给 `structural_issue` advisory）。
- **入参**：`{ beat, shot, findings[], protected_fields }`
- **返回**：`ShotPatch`
- **受保护字段（不可改）**：`id` / `stage` / `reference_plan` / `continuity_handoff` / `direction` / `shot_intent` —— 现状 `directing/orchestrate.ts:74-77` 已在代码层冻结这些键，角色 prompt 也要写明。
- **token 预算**：**650**。
- **注意力**：`[P]` 受保护字段白名单 + 四级路由 → `[M]` 原镜 + findings → `[R]` 原镜文本与 findings 并排（贴 recency）。
- **工具**：S-h3-anchor-validation（确定性）、read_image。**skill**：`repair-routing-and-facets.md`。
- **★待裁决 F4**：现状禁止改 `reference_plan`，导致「人物漂移 → 补一张 identity_subject 参考图」这条常用修法在架构上走不通。建议允许 repairer **提议** reference_plan 变更（写进 patch 的独立字段，由编排器决定是否采纳），而不是直接改。

#### E7 `approver` 审批闸门（**P3+ 角色化**）

- **职责**：把 BeatPlan 渲染成用户可看的审批卡，并解析用户决定。多为规则 + 呈现模板，几乎不需要推理。
- **入参**：`{ beat_plan, stage_candidates, constraints }`
- **返回**：`ApprovalDecision{ approved, chosen_stage?, notes? }`
- **token 预算**：**400**。**工具**：无。**skill**：`approval-card-and-decisions.md`。

### 15.3 角色 → 工具 / skill 授权矩阵

授权按 §13 三层模型声明：`global` → `pack` → `role`，deny 优先，**global 可被 deny**。

| 工具 | global | anima pack | h3 pack | 备注 |
|---|---|---|---|---|
| `catalog_search` | ✅ | pack 级 ✅ | **h3 deny** | 仅 Anima 词表；anima 主力读 facts.json，catalog 降为兜底；h3 改用 `S-h3-anchor-validation` |
| `catalog_build` | ✅ | **deny** | **deny** | 写操作，不给角色 |
| `catalog_relations` / `catalog_artist_add` | ✅ | **deny** | **deny** | 写操作 |
| `style_list` | ✅ | pack 级 ✅ | pack 级 ✅ | h3 beat-director 用 |
| `style_save` | ✅ | **deny** | **deny** | 写操作 |
| `profile_list` | ✅ | **deny** | **deny** | 面向用户的工具 |
| `prompt_author` / `prompt_compile` / `prompt_audit` / `prompt_expand` / `prompt_reverse` / `prompt_feedback` | ✅ | **deny（全部角色）** | **deny（全部角色）** | **自指回路**：角色调 prompt_author 会重入整条链 |
| `minimax_scenario` | ✅ | **deny** | pack 级 ✅ | H3 场景库 |
| session_search / ops_inspect_local_file / read_image | 由 DSH 提供 | role 级 | role 级 | 只给明确列出的角色 |

**Skill 授权**（`SkillGrant.kind`）：

| kind | 位置 | 注入 | 例子 |
|---|---|---|---|
| `dsh-skill` | DSH 预设层（`skills/<name>/SKILL.md`） | lazy（摘要行） | camera-image / camera-video / camera-multiview |
| `pack-skill` | `src/packs/<id>/skills/*.ts`（pack 共享） | lazy | anima 的 `anima-lexicon-tiers.md`（pack 内多角色共用） |
| `role-skill` | `src/packs/<id>/agents/<role>/skill.ts`（角色专用） | lazy（默认）/ always（≤4KB） | `h3-prompt-writing.md`（只给 shot-writer） |

**不变式（可机械校验）**：I1 共享物路径不含 RoleId 段；I2 专用物路径必含 role 段且为最后一个语义段；I3 下划线前缀段永不解析为 RoleId。

**必须写明的不对称**：tool 授权 = 模型之外的硬拒绝（`RoleToolGuard`，单调）；skill 注入 = 模型之内的软隔离（没注入就看不见，但模型仍可能被诱导谈论未注入的内容）。**文档里不许把 skill 隔离强度说成与 tool 等价。**

### 15.4 Anima 词表真相与陷阱清单（实现依据）

**查表方式**：必须用 `anima_form`（空格形式）查；用 `canonical`（下划线）会大量假 MISS。词表 `tags(tag_id, canonical, anima_form, category, usage_count, source)` 1,376,178 行 + `aliases` 36,725 行。

**高频可用景别**：full body 1,248,725 / upper body 1,098,595 / cowboy shot 782,300 / close-up 64,934 / wide shot 18,572 / portrait 133,737 / headshot (composition) 94,368 / half body 6 / **medium shot usage=2（近乎不可用）**。

**高频可用机位**：from behind 385,108 / from above 152,322 / from below 138,303 / profile 159,248 / dutch angle 165,318 / looking up 104,245 / looking down 159,817 / pov 245,704 / from front 499 / bird's eye view 224 / **high angle usage=2 / facing right 0**。

**全 MISS（不可写进 tag 区，只能降级到 NL）**：`shallow depth of field` / `24mm lens` / `35mm lens` / `50mm lens` / `85mm lens` / key light / fill light / rim light / side light / top light / soft light / volumetric / god rays / rembrandt lighting / butterfly lighting / split lighting / loop lighting / three-point lighting / rule of thirds / leading lines / framed composition / three-quarter view / over the shoulder / low angle / eye-level / extreme close-up / two-shot / establishing shot。

**真实高频但常被误当 MISS 的（可用）**：sunlight 95,786 / backlighting 41,967 / lens flare 44,840 / light rays 30,114 / silhouette 20,229 / sunbeam 12,007 / neon lights 3,919 / moonlight 4,876 / candlelight 1,602 / underlighting 948 / bloom 4,447 / depth of field 121,287 / blurry background 170,449 / focus blur 68,565 / bokeh 9,630 / perspective 9,716 / symmetry 2,729 / negative space 1,466 / vanishing point 1,277 / fisheye 6,037 / simple background 2,805,878。

**词表陷阱（同名不同义）**：`telephoto` 是**画师名**（category=artist, usage 24）· `macro` → 别名 `image macro (meme)` · `grain` → 画师（真词是 `film grain` 22,019）· `glow` → 别名 `glowing`（.85）。这些必须进 Tier-D 禁用清单。

**LIGHTING_BAN 的真实性质**：`dialect/anima.ts:582-606` 的 20+ 项禁词，`:756` 的注释自述这是 **camera-anima.json 所带 LoRA 的部署冲突，不是 Anima 模型事实**。因此它应当**降级为「仅 gpt-image-2 LoRA 启用时禁用」**，随 pack 的 `profile`（base / community-ft / lora-set）切换，而不是写成模型级硬规则。

### 15.5 调研暴露的现存缺陷（实现时必须处理）

| # | 位置 | 问题 | 处理方向 |
|---|---|---|---|
| D1 | `safety/rating.ts:82-86` | `RATING_SEEDS` 写 `rating_sensitive` / `rating_explicit`，但词表实测**全 MISS**（官方形式是 `sensitive` / `nsfw` / `explicit`）→ `compositing/audit.ts:215-218` 的 rating_seed 门对 sensitive/explicit **必然失败** | 修正形式；且该表本属 anima pack 的机器门，应下沉到 `packs/anima/audit/` |
| D2 | `directing/prompts.ts:192` vs `:222` | 「不得输出 JSON」与 output_contract 要求 JSON 自相矛盾 | 统一为 JSON |
| D3 | `directing/orchestrate.ts:395-423` | `composition_picture` / `motion_video` / `audio_reference` 三种 ReferenceRole 未绑定任何素材，写了不生效 | 新增 `reference-planner` 角色（E3）+ 编排层绑定 |
| D4 | `directing/prompts.ts` S4 | 只接受精确 `'pass'`/`'needs_revision'`，未做别名归一化，与 anima auditor 行为不一致 | 统一别名归一 |
| D5 | `compositing/writer.ts` | verbatim 约束与修复反馈被**追加到 rules 段尾部**（数据之后 → 位置效应最差区） | 移到输出契约之前 / 数据块之前 |
| D6 | `compositing/audit.ts:36-39` vs `dialect/anima.ts:641-642` | 两套 tag 预算（20/40 vs 12/50） | 统一到一套，写进 pack 常量 + 构建期校验 |
| D7 | `directing/orchestrate.ts:204-212` | resume 时剧本 hash 不符只给 advisory 并**跳过逐字对白检查** | 升级为阻断性 critical |
| D8 | `captain/resolve.ts` | 不走五槽位、无反注入句、用户原文直接进段 | 纳入五槽位 + 加反注入声明 |
| D9 | `compositing/writer.ts` persona | 承诺「你有一个工具：catalog_search」，但 team seam 无工具白名单 → **该承诺无法强制执行** | 改口径：检索由确定性 facts.json 注入提供，catalog_search 仅兜底且明确「最多 5 次」 |
| D10 | `model-capabilities` | `lockedOutputLang` 字段存在但无任何 family 设置 | 补 family 映射或删字段 |
| D11 | `workflow/engine.ts` | 失败只分 cancelled / llm_failed 两类 | 与 §13 的失败语义表对齐 |

---

## 附录 A：现状文件清单（搬移对照）

```
src/pe-framework/
├── anima.ts / h3.ts / index.ts
├── audit/{budget,rules-h3,rules}.ts
├── blueprint/{schema,semantic-schema,analyzer,project,repo}.ts
├── captain/{plan,resolve}.ts
├── compositing/{orchestrate,enrich,writer,auditor,repair,compose,audit,verbatim,vector-sim}.ts
├── dialect/{contract,registry,anima,anima-catalog,anima-vector,h3,anima-catalog.types}.ts
├── directing/{orchestrate,compile,continuity-check,ir-schema,prompts,engineering/emit}.ts
├── eval/{critic,evidence,rubrics/{anima,h3,compositing,contract}}.ts
├── llm/{transport,route,complete,subagent-v2,subagent-text,subagent-tool-runner,cancel,json-extract,host-ctx,task-text}.ts
├── pipeline/{runStage,judge-assembly}.ts
├── render/envelope.ts
├── safety/{rating,boundaries}.ts
├── schema/h3-shots.ts
├── styles/{schema,registry}.ts
└── workflow/{engine,guard,registry}.ts

src/
├── plugin/{index,config}.ts
├── resolver/{renderer,taxonomy,types}.ts + profiles/** + minimax/**
├── resources/{resolve,manifest}.ts
├── tools/（14 个）
├── utils/**
└── anima-knowledge/{browse,catalog-build,relations,verify}.ts

eval/feedback/store.ts
```

## 附录 B：待决策项（均已裁定）

> 下表 B1–B5 为架构层建议裁定；角色层三处分歧的权威裁定见 `docs/specs/2026-11-25-role-design-adjudication.md`。

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| B1 | `resolver/`（profile / minimax）是否也要 pack 化？ | ①留 kernel ②按模型分 | 留 kernel：profile 扩写是通用文本能力，minimax 场景库虽是 h3 专属但工具面中立 |
| B2 | `blueprint/` 的 schema 与 project 如何切？ | ①全留 kernel ②全进 pack | schema 进 kernel（IR 是跨模型词汇），`projectToAnima` / `projectToH3` 进各自 pack |
| B3 | `eval/rubrics/contract.ts`（契约 rubric）归属？ | ①kernel ②每 pack 一份 | kernel：它检查的是「输出是否符合契约」，与模型无关 |
| B4 | captain 的 `CaptainPlanV1` 是否允许 pack 扩展字段？ | ①固定 schema ②pack 可加 | 固定：船长只决定质量投入分配，扩字段会让控制流被计划污染 |
| B5 | `_template/` 是否随包发布？ | ①是 ②否 | 是：它是「加模型只改四类文件」这条验收标准的自证工具 |

| B6 | §15 的 7 角色是否直接作为 P0 施工表？ | ①是 ②基线 5 角色先搬移，新增 P3+ | **②**：P0–P2 按基线 5 角色，新增 lexicon/look-doctor/reference-planner/approver 标 P3+ |
| B7 | h3 角色是否授予 catalog_search？ | ①是 ②改确定性锚点校验 | **②**：h3 deny catalog_search，新增 `S-h3-anchor-validation`，persona 口径同步改写 |

---

## 附录 C：实施记录与真实出稿缺陷裁决（2026-11-26）

> 本附录记录 P0–P3 落地后，以 Civitai 高赞提示词为对照基准做**真实出稿验证**发现的缺陷处置。
> 全部缺陷来自 `prompt_author` 真实调用（非单测构造），裁决原则：**格式/别名类在源头确定性归一化；
> 语义缺失保持诚实失败，绝不用占位内容骗过 critical 门（保持 #44 `ok = !hasCritical`）**。

### C.1 阶段完成状态

| 阶段 | 状态 | 验证 |
|---|---|---|
| P0 接缝骨架（pack/types + registry + 3 pack + kernel 零分支） | 完成 | registry.test 9 用例；生产路径零改动保证信封逐字段一致 |
| P1 共享积木（kernel/steps: retry-parse + parallel） | 完成 | 176 files / 1585 passed；steps 零 import |
| P2 工具变薄（有限收敛，非全量委派） | **完成（有限收敛）** | 裁决不做全量委派 `pack.run`（详见 C.5）；只把纯模型元数据分支 `recommendationMedia` 收敛到 `getDialect(target).capabilities.media_targets` 声明；其余 18 处为工具壳/信封装配逻辑，保留并标注边界。14 工具签名/输出不变，author-e2e + compile-anima golden 20 用例全绿 |
| P3 第三 pack（sd 占位） | 完成 | `src/packs/sd/pack.ts` status:'pending'、sdTeam 两角色 persona 零复用；**不注册 sd dialect**（保留 sd→DIALECT_NOT_AVAILABLE 契约）；registry PACKS 加一行；三条 grep 判据空 |

**基线（2026-11-26 收尾）**：176 files / **1602 passed** / 1 skipped；`npx tsc --noEmit` exit 0；
`npm run build` exit 0；`npm run lint` **0 errors**（499 个既有 `no-explicit-any` warning，非本次引入）。

### C.2 真实出稿缺陷裁决表（#44–#53）

| # | 缺陷（真实出稿现象） | 根因 | 处置 | 判定 |
|---|---|---|---|---|
| 43 | 子代理 `stopReason=error` 无 diagnostic/output 被误报质量差 | transport 空产出 | 补 output 尾部摘要 + 缺省 1 次 llm 重试（#42） | 已修 |
| 44 | h3 有 25 条 critical 仍 `ok=true`（谎报通过） | `ok=!loopExhausted`（只数预算耗尽，不数未清 critical） | `ok=!hasCritical`；repair catch 计入耗尽 | **已修（核心诚实判据）** |
| 45 | 空台词 `S1 says: <d>[English] </d>` | `buildDialogue` 只判 `!raw`，`{text:''}` truthy | 显式判空 text | 已修 |
| 46 | camera 输出 `[object Object]` | S2 吐 camera 对象，未归一化 | `normalizeS2Shots` 结构展开 + advisory | 已修 |
| 47 | anima positive 尾部 5–6 段长散文（Civitai 基准是纯 tag） | audit 只校验字符数不校验句数 | `NL_MAX_SENTENCES=4` 句数门 | 已修 |
| 48 | h3 purpose_tag 非法（develop/turn）、color_ids 形态错 | 模型部分守契约 | `parseBeatDirectorOutput` 别名映射 + color_ids 三形态归一；未知值留门失败 | 已修（仅格式，不补语义） |
| 50 | compileH3 对 `what:""` 报「缺少 what 字段（当前字段: what…）」自相矛盾 | 字段存在但为空串与真缺未区分 | 按 `'what' in shot` 分两文案，空串明确指向 S3 覆盖 | 已修 + 2 测试 |
| 51 | 3 条 `h3_audit duration_seconds must be between 4 and 15` | H3 官方 [4,15]s 是**整片**约束，被错套到逐镜 fragment（insert 上限 2s） | `rules-h3` 加 `fragment` 开关：fragment 只校验 d>0、maxShots 不再按片长推算；编排器逐镜传 `fragment:true`；整片默认口径不变 | 已修 + 2 测试 |
| 52 | S3 contract 要求「原样回抄 who」但 S2 从不产出 who | S2 只产出 `shot_intent.narrative_subject`（主体 id）；prompt 路径文案虽对（body=`{beat,characters,locations}`）却无值可抄 | `parseBeatDirectorOutput` 从**已有** `narrative_subject` 派生 who（不编造；缺失仍留空）；S3/S5 duration 文案改为 purpose_tag 区间，消除与 S2 契约自相矛盾 | 已修 + 测试 |
| 53 | 修复镜报 `agent name "pm-shot-repairer-21" is already used` | 单节点撞名自愈上限固定 20，host 注册表历史名累到 21+ | 上限放宽到 128 + 从报错名解析序号跳号；attempts 仍不烧预算 | 已修 + 边界测试 |

### C.3 关键裁决（不可翻案）

1. **outputSchema 强制结构化不可行**：`DirectingDeps` 无 schema 通道；`SubagentV2RunnerOptions.outputSchema`
   在 `transport.ts` 未透传；且实测失败是 `stopReason=error`+output 空，schema 只约束「有输出时的形态」，救不了空输出。
2. **duration 双口径以「整片 vs fragment」裁决**，不放宽整片契约，也不改 purpose_tag 区间（那会丢叙事节奏语义）。
3. **who 派生的边界**：只从 `shot_intent.narrative_subject` 这一已有字段派生；无该字段时 who 仍缺、who 三级对齐照旧显式失败，不用占位骗门。
4. **sd pack 保持 pending、不注册 dialect**：证明「加模型只改 pack + registry 一行」的装配目标，同时不破坏现有 `sd→DIALECT_NOT_AVAILABLE` 测试契约。
5. **子代理撞名自愈保留有限护栏**（128 次 + 收敛），`attempts-=1` 语义保留，防病态循环。

### C.4 真实出稿残余（诚实记录，未虚构修复）

- `engineering_emit_unavailable:preset_root 未解析，三件套未落盘` —— 工程输出物落盘仍待 preset_root 接线。
- 子代理偶发 `stopReason=error` 空产出（环境性，与会话内多次模型切换/宿主 route 不稳相关）——非代码可完全消除，靠 #42 重试 + #44 诚实判定兜底。
- h3 仍可能出现 `continuity_handoff` 四通道缺失、跨镜时间不连续等语义级 critical —— 由模型产出质量决定，保持诚实失败，不填占位。
- Civitai 对照：anima 已达「tag 主体 + ≤4 句 NL 尾」形态（R6 对齐）；h3 结构门已可判定，剩余差距在语义遵守度而非框架。
| B8 | D1–D11 现存缺陷何时修？ | ①P0 一起修 ②按 pack 归属 P1–P3 | **②**：P0 零行为变更，缺陷按 pack/kernel 归属分流到 P1–P3（见裁定文档 §裁定三） |

### C.5 P2「有限收敛」裁决（工具壳与 pack 边界不匹配）

逐段审读 `src/tools/prompt-author.ts`（2019 行）后，**不做全量委派 `pack.run()`**，理由与处置如下：

1. **判据范围**：三条硬约束 grep 只检查 `src/kernel/` 与 `src/packs/`（均已全空）；`prompt-author.ts` 的 19 处 `target` 分支不在判据内，全量委派不是验收刚需。
2. **能力边界**：`ModelPack.run(input,deps)`（`src/kernel/pack/types.ts:203-216`）只覆盖 orchestrator 核心（anima→`orchestrateCompositing`、h3→`orchestrateDirecting`），**不含** prompt-author 的预检 / variant 校验 / recommendationMedia / intentBase 组装 / blueprint 增量 / JoyExtra 过滤 / 信封装配等工具壳逻辑。这些分支与信封逐字节 / golden 强绑定，硬委派会破坏刚稳定的行为与 14 工具签名。
3. **已收敛点（纯模型元数据）**：`recommendationMedia` 由 `target === 'h3' ? 'video' : 'image'` 改为从 `getDialect(target).capabilities.media_targets[0]` 读取（anima `['image']` / h3 `['video']`，未声明回退 image；sd/generic 已在 `isDialectReady` 门返回）。验证：`author-e2e` + `compile-anima` golden 20 用例全绿。
4. **保留并标注边界的 18 处**：patchAnima/patchH3（:596/:598）、`normalizeDraftToInput`（:655）、variant 校验（:1130）、advisory（:1203/:1248）、intentBase 组装（:1271/:1273）、h3 directing 路由（:1283–1390）、blueprint 增量（:1429/:1456）、rating 注入（:1490）、compositing（:1501）、JoyExtra/mergeRepairSlots（:1727/:1771/:1911/:1933/:1942）。它们属编排路由 / 信封装配，判为工具壳职责，非 pack 声明能替代。
5. **结论（历史裁决）**：P2 目标「加模型 kernel/tools 零改动」由 P0 接缝 + 现有 dialect 注册表已达成（新增模型只改 pack + registry 一行 + docs）；工具壳内的 target 分支保留属当时记录的架构边界。

### C.6 后续实施范围裁决（2026-11-28）

后续 owner 实施任务明确要求：`prompt_author` 完成预检后解析 pack，并以 `pack.run(input, deps)` 执行一次完整的模型专属生命周期；其余工具按 §8.2 路由。该更晚且更具体的授权范围**覆盖 C.5 的有限收敛决定**。因此 C.5 保留为历史记录，不再是当前验收标准；仍留在 `prompt-author` 的模型专属 target 分支、将其描述为「不是验收失败」或仅提供 P0 转发接缝，均不满足实施任务。公共 shell 可保留模型无关的预检、依赖装配、信封/持久化和错误归一；Anima/H3 各自的模型专属编排、分支、输出投影须归入其手写 pack 实现，不得用通用管线解释器替代。实施状态及新增检查结果须另记于实现记录，不能沿用下面的历史基线作为本轮验证结果。

**P2 收尾基线（历史）**：176 files / **1602 passed** / 1 skipped；`npx tsc --noEmit` exit 0；`npm run build` exit 0；`npm run lint` 0 errors（499 既有 warning）。三条 grep 判据全空。
