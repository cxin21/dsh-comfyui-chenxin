# Skills / Tools 目录分层与作用域设计

> 目标读者：`prompt-forge` 的维护者。本文给出一套**可直接落地**的 skills / tools 分层与授权模型，覆盖全局共享、pack 内共享、角色专用、临时四层，并给出 TypeScript 类型、运行时校验、失败语义、迁移顺序与测试方案。
>
> 所有结论标注来源：代码为 `文件:行号`，外部资料为 URL。凡联网未找到权威出处者，显式标注「未找到权威资料，以下为推导」。

---

## 0. 一句话结论

**工具（tool）是可执行能力，靠 DSH 的 agent scope 做硬隔离；技能（skill）是指令注入，靠 pack 的声明式 grant 做软隔离。两者都必须按「全局 / pack 共享 / 角色专用」三层分开存放，且"角色专用"必须物理落在以角色 id 命名的目录段下，共享物必须不含任何角色段——这条规则可以被单元测试机械校验。**

---

## 1. 现状事实

### 1.1 DSH 的 skill 机制：指令注入，不是能力授予

**skill 的定义与加载**（`skills/<name>/SKILL.md`）：

- 前身解析在 `loader.js:286-320` 的 `parseSkillFrontmatter`，使用 `loader.js:232-284` 的极简 YAML 解析器。必需键 `name` + `description`，可选 `whenToUse` / `metadata` / `disable-model-invocation` / `user-invocable`。
- **解析器显式拒绝顶层列表与 flow mapping**（`loader.js:241-243`）。这意味着：**一个 SKILL.md 无法在 frontmatter 里声明自己需要哪些工具**。技能与工具在格式层面就是解耦的。
- 注册入口 `loader.js:405` `const unregister = skills.registerProvider((control) => {...})`，本 preset 把自己捆绑的 3 个技能注册为一个 provider（带文件 watcher）；`loader.js:644` 打日志「registered N bundled skills via ctx.skills provider (with file watcher)」。
- `agent.cordis.yml` 声明了 `tool-skill`（`@deepseek-ai/dsh-tool-skill`），其职责是「registers the model-facing `skill` tool, injects the `<available_skills>` catalog as a system reminder each step, and auto-loads skills when the user types `/skill-name`」。

**关键性质**：`skill` 工具加载的是 SKILL.md 全文，**改变的是模型行为（注入指令），不是模型能做什么（授予能力）**。本会话的系统提示亦印证这一点：「This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.」

**skill 的 token 成本有实测数据**（本仓库 3 个技能）：

| 文件 | 字节 |
|---|---|
| `skills/camera-image/SKILL.md` | 23,832 |
| `skills/camera-multiview/SKILL.md` | 15,454 |
| `skills/camera-video/SKILL.md` | 11,309 |
| 合计 | 50,595 |

外加 `skills/camera-image/references/field-reference.md` 11,945 B、`references/pipeline.md` 8,022 B。**50 KB ≈ 15K tokens 的潜在注入量**——这直接决定了后文「skill 必须懒加载 + 按角色裁剪」的设计。

### 1.2 现有工具授权机制：三条路径，两条已死

#### 路径 A：旧 seam 的 `toolFilter`（已死）

`plugins/prompt-forge/src/pe-framework/llm/subagent-tool-runner.ts`：

- `:20` `export const PIPELINE_TOOL_ALLOW = ['catalog_search'] as const;`
- `:30` `const allow = opts?.allow ?? PIPELINE_TOOL_ALLOW;` —— **已经支持按调用传入白名单**
- `:56` `toolFilter: { allow: [...allow] },`（在 `:52` 的 `ownerCtx.subagents.start('spawn', {...})` 内）

但它是**孤儿代码**：grep 显示 `createSubagentToolRunner` / `PIPELINE_TOOL_ALLOW` 只在该文件自身、`transport.ts:169`（注释）、`tests/pe-framework/llm/subagent-tool-runner.test.ts` 出现，**没有任何生产调用方**。

`src/pe-framework/llm/subagent-text.ts:56` 的 `toolFilter: { allow: [] }` 同理——旧的「架构级工具封禁」，也不在活路径上。

#### 路径 B：新 seam 的 spec 里**没有**工具白名单（当前活路径）

`src/pe-framework/llm/transport.ts`：

- `:162-165` `resolveTransport(ctx, opts) { void opts.prefer; return createSubagentV2Transport(ctx, opts) }` —— team-only，2026-11-24 用户裁定不再静默回退 direct。
- `:129-138` 注释原文：

  > 注意：新 seam 的 spec 里**没有工具白名单**（旧 seam 的 toolFilter），子代理可用工具由它自己的 composition 决定——需要 catalog 证据时改为在 prompt 里注入确定性检索结果。

- `:155-161` 返回 `undefined` 表示 seam 不可用，调用方必须抛 `transport_unavailable` / 出 `transport_team_unavailable` advisory，**不得回退**。

`src/pe-framework/llm/subagent-v2.ts`：

- `:9-15` 文档表格自陈：旧 `start(provider, req)` 有 `toolFilter: { allow: [...] }`，新 `startActivation(spec)` **没有**。
- `:38-52` `SubagentV2HostCtx` 接受的 spec 字段**恰好是**：`provider, label, name?, prompt, parent, signal, delivery, outputSchema?, agentOptions?`。**没有任何 tool / skill 字段。**
- `:54-66` `hasSubagentV2Seam`（try/catch：host guard proxy 对未声明的 inject 抛错，见 ref #40）。
- `:98` `provider = opts.provider ?? 'spawn'`；`:118` `delivery: 'caller'`。

#### 路径 C：workflow 的 role 完全无能力面

`src/pe-framework/workflow/types.ts`：

- `:22` `export type RoleRunner = (taskText: string) => Promise<string>;`
- `:27-38` `WorkflowNodeSpec` 精确等于 `{ id: string; role: string; executor?: WorkflowExecutor; maxAttempts?: number; labelPrefix?: string }` —— **没有 tools / skills / grants**。

`src/pe-framework/workflow/engine.ts`：

- `:196-209` `resolveRunner` 只把 `{ resolveRoute, parent, signal, labelPrefix, name, prefer }` 传给 `resolveTransport`，**能力信息从不抵达 transport**。
- `:1-12` 引擎自述职责：「引擎只做四件事」= resolve executor / run node / classify+retry / record trace；「它**不**吞掉控制流」。

`src/tools/prompt-author.ts`（113,535 B / ~2019 行）：

- `:1230-1235` roleRunner 闭包：

  ```ts
  (role, labelPrefix) => {
    if (!workflow.hasExecutor({ id: role, role })) return undefined;
    return (taskText) => workflow.runRole({ id: role, role, labelPrefix }, taskText);
  }
  ```

  **角色名是唯一的身份标识，没有任何 per-role 能力面。**

实际在用的角色名：h3 路径 `:1296-1300` = `script-analyst` / `beat-director` / `shot-writer` / `continuity-auditor` / `shot-repairer`；anima 路径 `:1529-1537` = `enrich` / `writer` / `auditor` / `repairer`；另有 `:1243-1244` 的 `enrich` / `blueprint`、`:1516` 的 `captain`，以及 `intent` / `critic` / `probe`。

#### 路径 D：现有唯一的"隔离"是断环，不是授权

`src/pe-framework/workflow/guard.ts:5-9` 原文：

> teammate 继承父 agent 的工具面——如果父 agent 所在会话挂着本插件，teammate 也就**能看见 prompt_author**。于是出现一条自指的回路：prompt_author → 角色节点 → teammate → prompt_author → … 旧 seam 有 `toolFilter: {allow: []}` 做架构级隔离；新 seam 的 spec 里**没有工具白名单**，只能靠「不发起」来断环。

实现是身份式而非布尔式（`:11-21` 解释布尔标志会对同会话的合法并发顶层调用产生假阳性）：

- `:23-30` `interface WorkflowScope { ownerAgentId?: string; depth: number }` + `const scopes = new WeakMap<object, WorkflowScope>();`
- `:62-69` `isNestedWorkflowCall(ctx, callerAgentId?)` = `depth > 0 && ownerAgentId !== undefined && callerAgentId !== undefined && scope.ownerAgentId !== callerAgentId`

落地在 `src/tools/prompt-author.ts:1084-1092`：

```ts
const callerAgentId = (exec as unknown as { agent?: { id?: string } } | undefined)?.agent?.id;
if (isNestedWorkflowCall(ctx, callerAgentId)) throw new Error('nested_workflow_refused：…');
```

**结论**：现状是「角色没有任何能力声明，teammate 继承父工具面，唯一的防线是一个断环检查」。这正是本次要修的东西。

### 1.3 DSH 已提供但尚未被使用的两个原生原语

#### 原语 1：per-scope 工具限制 `restrict()` / `guard()`

`plugins/prompt-forge/node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts`（v0.1.1-rc.2）：

- `:471-480` `ToolRestriction { readonly allow?: readonly string[]; readonly deny?: readonly string[] }`，doc：「Per-scope filter over global tools. Restrictions intersect and do not affect scoped registrations or the reserved Code Mode transport.」
- `:611` `restrict(filter: ToolRestriction): () => void`，doc `:602-609`：「Restrict global tools for the calling agent scope. **Empty filters, unknown names, scope-local names, and reserved transport names fail.** Restrictions intersect; scoped registrations remain visible.」
- `:481-489` `ToolGuard = (execution: Readonly<ToolExecution>) => string | undefined`，doc：「A monotonic execution guard… Returning a reason denies the call; returning `undefined` leaves it unchanged. **Because guards have no allow result, listener ordering cannot turn a denial back into permission.**」
- `:622` `guard(guard: ToolGuard): () => void` —— 普通 ctx 注册 = 全局；通过 `agent.ctx` 注册 = 仅该 agent。

实现侧（`lib/index.js`）：

- `:2779-2796` `restrict()` 开头 `const scope = scopeOf(this.ctx); if (scope === void 0) throw new Error("tools.restrict() requires a scoped context (agent.ctx): a context-global restriction would mask every agent — deny the tool for the intended agent instead");`
- `:2811-2820` `guardReason(exec)`：先查全局层，再 `if (exec.agent === void 0) return void 0;` 后遍历 `this.layers.chainLayers(exec.agent)`。

**`view(scope)` 的祖先陷阱**（`index.d.ts:625-648`）是本设计最重要的一条约束：

> A restriction filters what a scope **inherits** — the global layer and every ancestor layer on its chain — and **never what its OWN layer registers**. That exemption is what a per-child capability filter has to keep intact… Reading the exempt set as "the global layer" instead of "not mine" held only while every model-facing tool sat in the host composition. **Once presets moved them onto the agent plane they became an ANCESTOR contribution, so a child's filter silently stopped constraining anything it was given.**

翻译成本仓库语境：本插件的 14 个工具是在 **preset 层**用 `ctx.tools.register(...)` 注册的（`src/plugin/index.ts:85-98`）。preset 层是子 agent 的**祖先层**。所以即便我们拿到子 agent 的 scope 并调用 `restrict({ allow: [...] })`，限制**确实生效**（因为限制作用于"继承来的"部分，而 preset 层正是继承来的）。**这一点是可行的，前提是能拿到子 agent 的 scoped context。**

#### 原语 2：skill 的 `scope` 参数

`temp/audit/skill-index.ts`（`@deepseek-ai/dsh-skill/src/index.ts` 抽出）：

- `:115-122` `export interface SkillViewOptions extends SkillLookupOptions { readonly scope?: ScopeKey | undefined }`，doc：「Viewing scope (the calling agent); omitted reads the global layer alone.」
- `:473` `async list(options: SkillViewOptions = {})`；`:484` `snapshot(...)`；`:503` `async get(name, options: SkillViewOptions = {})`。**`scope` 是 list / get / snapshot 的一等参数。**
- `:349-360` `SkillRegistry` 类 doc：

  > A registration files into the layer of its calling context's scope (`scopeOf`): host rows and repository plugins land in the global layer, while **a plugin mounted by an agent preset's standing composition lands in that preset's layer**. A read merges the global layer with the viewing scope's chain — the nearest layer's entry wins a duplicate name outright, and the rank order decides duplicates only within one layer.

- `:39` `const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/` —— **kebab-case 强制**。

#### 原语 3（受限）：`agentPreset` 是唯一的原生 per-child 能力杠杆，但当前不可用

`temp/audit/dsh-subagent-types.ts`：

- `:129-137` `SubagentCapabilities { agentOptions; agentPreset; outputSchema; depthLimit }`
- `:142-153` `agentPreset?: string` doc：「Independent preset id; omission joins the parent's current generation. **Requires a provider with `capabilities.agentPreset` that does not inherit parent context.**」

`temp/audit/dsh-subagent-index.ts:582` 的拒绝分支：`if (request.agentPreset !== undefined && (!provider.capabilities.agentPreset || provider.inheritsParentContext))` → 抛错。

**判定**：本插件走的是 `provider: 'spawn'`（`subagent-v2.ts:98`），而 guard.ts 的存在本身就证明 `spawn` **继承父上下文**。`agentPreset` 在 `main.js` 中出现 **0 次**。因此 `agentPreset` **当前不可用**，不能作为本设计的依赖。

### 1.4 现有 14 个工具的清单与归属建议

注册点 `src/plugin/index.ts:85-98`；`export const inject = ['tools', 'llm', 'settings', 'subagents'];`（`:38`）。名字由 `grep -h "    name: '" src/tools/*.ts` 核实（14 个唯一名；`defineTool` 出现 19 次因为部分文件定义两个）。

| # | 工具 | 文件 | 性质 | **建议归属** |
|---|---|---|---|---|
| 1 | `catalog_search` | `catalog-search.ts` | 纯查询，零 LLM；anima 词表 | **pack 共享**（`packs/anima`），但需 `ToolGrant` 才能被角色调用 |
| 2 | `catalog_artist_add` | `catalog-artist-add.ts` | anima overlay 写 | **pack 共享**（写操作，仅 author/captain 角色授权） |
| 3 | `catalog_build` | `catalog-build.ts` | anima FTS5 重建 | **pack 共享**（运维级，默认不给任何角色） |
| 4 | `catalog_relations` | `catalog-relations.ts` | anima 关系 overlay CRUD | **pack 共享**（运维级） |
| 5 | `prompt_author` | `prompt-author.ts` | 双 target 主入口，113 KB | **全局**（对外唯一入口，永不下沉；且必须对 teammate 硬拒绝，见 §4.4） |
| 6 | `prompt_compile` | `prompt-compile.ts` | 确定性编译，h3+anima | **全局**（确定性、无 LLM、无副作用） |
| 7 | `prompt_audit` | `prompt-audit.ts` | 确定性审计 | **全局**（同上） |
| 8 | `prompt_expand` | `prompt-expand.ts` | profile 驱动的扩写 | **全局** |
| 9 | `prompt_reverse` | `prompt-reverse.ts` | profile 驱动的反推 | **全局** |
| 10 | `prompt_feedback` | `prompt-feedback.ts` | SQLite 存储 | **全局**（用户反馈闭环） |
| 11 | `minimax_scenario` | `minimax-scenario.ts` | h3 场景模板（带 rating gate） | **pack 共享**（`packs/h3`） |
| 12 | `profile_list` | `profile-list.ts` | profile CRUD | **全局** |
| 13 | `style_list` | `style-list.ts` | 82 个预设，`applies_to` 过滤 anima/h3/sd | **pack 共享**（按 `applies_to` 分流到各 pack；`sd` 项暂留在 kernel 待 `packs/sd` 出现） |
| 14 | `style_save` | `style-save.ts` | 写 `assets/style-presets/`，id `^[a-z0-9_]+$` | **全局**（写的是共享资产，不属于任何 pack） |

`src/tools/h3-rating-gate.ts` **不是工具**——导出 `H3_RATING_UNSUPPORTED_HEAD` 与 `h3RatingUnsupportedError(detail, pointer)`，是共享错误串模块（`h3_rating_unsupported` 的单一真源）。

工具定义形状（`catalog-search.ts`）：

```ts
defineTool({
  name, description,
  parameters: { tag: {...}, mode: {...}, limit: {...} },
  output: { schema: { type: 'string', description }, render: (_a, v) => [{ type: 'text', text: v }] },
  async execute(args) { ... },
})
// 注册助手：export function registerCatalogSearchTool(_ctx: Context, _config: Config)
```

### 1.5 已存在的 pack 规范：`ToolGrant` 被引用但从未定义

`plugins/prompt-forge/docs/specs/2026-11-25-model-pack-architecture.md`（852 行）是本设计的**上位规范**，不得与之冲突：

- `:15` 判据原文：「这段代码换一个模型还要改吗？」要改的进 pack，不要改的进 kernel。
- `:99-113` 三条硬约束：
  - **A** kernel 里不允许出现 target 分支判断（无 `if (target === 'h3')`，无 `switch (dialect.id)`）
  - **B** pack 之间不允许横向依赖：「`packs/anima/` 不得 import `packs/h3/` 的任何东西。共享需求一律下沉到 `kernel/` 或 `assets/shared/`」
  - **C** 不引入通用管线解释器（明确不做 `runPipeline(spec)`）
- `:115-124` 共享积木不共享流程：`kernel/steps/` 可放 `retry-parse` / `parallel` / `fan-out` / `task-text`；**控制流（阶段顺序、闸门位置、修复粒度、兜底策略、循环次数）不共享**。
- `:346-365` 已有类型：

  ```ts
  interface AgentTeam { roles: Record<RoleId, AgentRole> }
  interface AgentRole {
    id: RoleId; name: string; persona: string; outputSchema: SchemaRef
    blocks(ctx: RoleContext): DataBlock[]; rules: string[]
    /** 可用工具授权（anima writer 可查 catalog，h3 writer 不需要） */
    tools?: ToolGrant[]        // ← :363-364
  }
  ```

  **`ToolGrant` 在整个仓库只出现在这一行，从未被定义。`SkillGrant` 出现 0 次。**

- `:400-421` `KnowledgeSpec { vocabulary?: {...}; tokenizer?: {...}; rubric?: {...} }`；`kernel/resources/manifest.ts` 的 `assertKnowledge(spec)` 取代硬编码 `assert*`。
- `:211-228` 知识资产物理位置：`tag-catalog.sqlite`（FTS5，约 139 万行）在 `<preset>/assets/knowledge/anima-prompt-v1/tag-catalog.sqlite`；`resources/resolve.ts` 的 `resolveKnowledgePath({skillDir, asset})` 按三级解析：`<root>/assets/knowledge/<skillDir>/<asset>` → `<root>/skills/<skillDir>/knowledge/<asset>` → 新路径。
- **`:809` non-goal #3 原文：「不把 AGENTS.md / skills 当运行时调度机制——它们是文档资产，不是 pack 的一部分」**

#### 1.5.1 必须先解决的一处规范冲突

`model-pack-architecture.md:809` 与本次需求（"每个角色各自能用的 skills"）**直接冲突**。解决方式是区分两个同名概念——这不是文字游戏，两者机制完全不同：

| | **skill-A：DSH 注册的 SKILL.md** | **skill-B：pack 的角色技能片段** |
|---|---|---|
| 载体 | `skills/<name>/SKILL.md` | `packs/<id>/agents/<role>/skill/*.md` 或 `assets/packs/<id>/skills/*.md` |
| 谁加载 | 模型调 `skill` 工具（或用户 `/name`） | **插件自己**，在组装角色 prompt 时确定性注入 |
| 作用 | 指令注入（改行为） | 指令注入（改行为） |
| 归属 | 全局（host / preset 层） | **pack 资产** |
| 是否受 grant 约束 | 受（原生 `scope` 参数） | 受（pack 声明 + 加载期校验） |
| 与 `:809` 冲突吗 | **不冲突**——`:809` 说的正是 skill-A 不能当调度机制 | **不冲突**——skill-B 是 pack 数据，`:809` 从未禁止 |

**结论**：`:809` 针对的是 skill-A。skill-B 是 `AgentRole.persona` / `rules` 的自然延伸，本来就该进 pack。本设计新增 `SkillGrant` 管 skill-B，并在 §3.4 说明 skill-A 的边界。建议同时修订 `:809` 的措辞，把「skills」明确为「DSH 注册的 SKILL.md」，避免后续误读。

---

## 2. 业界做法

### 2.1 工具数量与选择准确率：有量化研究，且结论一致

**(a) 150 工具的实测曲线**（SixDegree，2026-03-22，6 个模型 × 5 档规模 × 60 prompt）

| 模型 | 25 | 50 | 75 | 100 | 150 |
|---|---|---|---|---|---|
| Grok 4.1 Fast | 86.7% | 83.3% | 80.0% | 83.3% | 76.7% |
| GPT-5.4 Mini | 85.0% | 85.0% | 80.0% | 83.3% | **failed** |
| GPT-4o | 81.7% | 78.3% | 73.3% | 76.7% | **failed** |
| Claude Haiku 4.5 | 81.7% | 80.0% | 78.3% | 80.0% | 76.7% |
| Claude Sonnet 4.6 | 78.3% | 73.3% | 73.3% | 76.7% | 75.0% |

- **退化从 25–50 个工具之间开始**。
- OpenAI API 硬上限 128 工具，150 时直接失败（不是退化，是墙）。
- 延迟同步恶化：Claude Sonnet 从 4,728 ms（25 工具）涨到 27,935 ms（150 工具）。
- 跨服务混淆随工具数增长（Claude Haiku 从 0 → 4 次）。
- 来源：<https://sixdegree.ai/blog/mcp-tool-overload>

**(b) 短名单长度的机会校正分析**（Meta，arXiv:2605.24660）

- BFCL（370 工具）上，自适应深度策略 `K=2.2` 达到 `93.1±0.5%` 的**下游选择准确率**，而固定 `K=5` 只有 `87.1%`——**差 6 个百分点**。
- 中等难度查询（金标排 2–5 名）差距扩大到 `76.8%` vs `60.9%`。
- 用 embedding scorer 复现，差距扩大到 `96.1%` vs `84.6%`（11.5pp），中等难度 `80.1%` vs `50.0%`（**30pp**）。
- 论文结论原文：「These results indicate that adaptive depth not only presents the right tool more efficiently but also improves the LLM's ability to choose it **by reducing distractor load**.」
- 成本口径：「At roughly 200 tokens per tool description, a shortlist of 100 candidates consumes 20K tokens before the query is even processed.」
- 来源：<https://arxiv.org/html/2605.24660v2>

**(c) 路由规模退化**（arXiv:2606.17519，110 agent / 584 tool 的企业目录）

- under-specified 请求的 routing F1 下降 **16–23 个百分点**。
- 退化被分解为 **retrieval gap**（找不到）与 **confusion gap**（即使完美检索，oracle 天花板也掉 10pp）。
- embedding 短名单在全规模上回收 **+10–11pp F1**；真实流量标注研究（1,435 条人工标注）确认 **+10–17pp**。
- 来源：<https://arxiv.org/abs/2606.17519>

**(d) 技能库规模**（arXiv:2605.24050，2026-05）

- 从小型有用技能集扩到 **202 个技能库**，性能下降**最多 21%**。
- 关键分解：**skill shadowing**（库变大后模型选错技能）随规模增长且显著；**context overhead**（上下文变大）效应小且与零不可区分。
- 论文结论原文：「This observed asymmetry establishes that the **skill selection failure, not the enlarged context, is the primary bottleneck** when expanding the skill libraries.」
- 来源：<https://arxiv.org/abs/2605.24050>

> **对本仓库的直接含义**：`prompt-forge` 有 14 个工具、3 个 SKILL.md、82 个风格预设、36 张艺术指导卡。14 个工具远低于 25 的退化起点，**所以"给全部角色全部 14 个工具"在准确率上不是灾难**。但 (d) 的结论对本设计更致命：**角色技能库一旦按 pack × 角色展开（anima 5 角色 + h3 5 角色 + 未来 SD/Kling），技能数量会迅速超过"选择失败"阈值**。所以分层的首要目的不是准确率，而是**可预测性**（角色不该看见它不该用的东西）与**规模可持续性**（新增模型不放大现有角色的选择面）。

### 2.2 最小权限：权威出处

**OWASP MCP Security Cheat Sheet**（<https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html>）§1 Principle of Least Privilege：

> - Grant each MCP server the **minimum permissions needed for its function**.
> - Use **scoped, per-server credentials** — never share tokens across servers.
> - Request narrow OAuth scopes (e.g. `mail.readonly` instead of `mail.modify`).
> - Prefer ephemeral, short-lived tokens over long-lived PATs.

其 Do's 第一条：「Enforce least privilege **per MCP server and per tool**.」

同文档 §12 给出了本设计最需要的一条**架构级**理由：

> Treat every tool response as **untrusted data**… **Enforce authorization and validate subsequent tool calls in trusted application code, independently of the model's interpretation.**

即：**授权必须在模型之外执行**。这与 §1.3 中 `ToolGuard` 的「monotonic, guards have no allow result」设计完全同构——DSH 已经提供了"授权在模型之外"的机制。

**Anthropic 官方 agent 设计指引**（`anthropics/skills` 仓库 `skills/claude-api/shared/agent-design.md`，<https://raw.githubusercontent.com/anthropics/skills/main/skills/claude-api/shared/agent-design.md>）"Designing Your Tool Surface" 一节给出互补的判据——**何时把一个动作提升为独立工具**：

> A **bash tool** gives Claude broad programmatic leverage… But it gives the harness only an opaque command string… Promoting an action to a **dedicated tool** gives the harness an action-specific hook with typed arguments it can **intercept, gate, render, or audit**.
>
> **Rule of thumb:** Start with bash for breadth. Promote to dedicated tools when you need to **gate, render, audit, or parallelize** the action.

> 本仓库语境：`catalog_artist_add` / `catalog_build` / `catalog_relations` 是**写**操作（改 overlay / 重建 FTS5），`style_save` 写共享资产。按此判据它们**应当**是独立工具（它们确实是），但**不应该对任何角色开放**——它们只服务于顶层 author 流程与运维。

### 2.3 Progressive disclosure：三层模型与"按需"的代价

**Anthropic "Equipping agents with Agent Skills"**（<https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills>）给出 progressive disclosure 的经典三层：

> This metadata is the **first level** of *progressive disclosure*: it provides just enough information for Claude to know when each skill should be used without loading all of it into context. The actual body of this file is the **second level** of detail… skills can bundle additional files within the skill directory and reference them by name from `SKILL.md`. These additional linked files are the **third level** (and beyond) of detail, which Claude can choose to navigate and discover only as needed.

同一文档的 "Structure for scale" 建议直接对应本设计的 token 预算策略：

> When the `SKILL.md` file becomes unwieldy, split its content into separate files and reference them. **If certain contexts are mutually exclusive or rarely used together, keeping the paths separate will reduce the token usage.**

> 这条正是「角色专用 skill 分目录」的官方依据：**互斥的上下文分开放，token 才会真的省下来**。如果 anima writer 的技能和 h3 writer 的技能放在同一个目录里一起注入，progressive disclosure 就失效了——因为它们在同一个上下文里被同时加载。

**工具侧的 progressive disclosure**（同仓库 `agent-design.md` "Scaling the Tool and Instruction Set"）：

> | **Tool search** | Many tools available, but only a few relevant per request. Don't want all schemas in context upfront. | Claude searches the tool set and loads only relevant schemas. **Tool definitions are appended, not swapped - preserves cache**. |
> | **Skills** | Task-specific instructions Claude should load only when relevant. | The skill's description sits in context by default; Claude reads the full file when the task calls for it. |
>
> Both patterns keep the fixed context small and load detail on demand.

**一个常被忽略的代价**（同文档 "Caching for Agents"）：

> | Adding/removing tools mid-session invalidates the cache. | Use **tool search** for dynamic discovery - it appends tool schemas rather than swapping them, so the existing prefix is preserved. |

> **对本仓库的含义**：`prompt-forge` 的角色是**一次性 teammate**（`delivery: 'caller'`，`subagent-v2.ts:118`），每个角色只跑一次、没有多轮，**因此不存在"mid-session 换工具破坏 cache"的问题**。这是我们相对长驻 agent 的一个结构性优势——可以在角色启动时一次性定死工具面，不必付出缓存代价。

### 2.4 工具继承陷阱：本仓库已有实证

这是**唯一一个我们有一手证据、不需要外部资料**的条目。

`workflow/guard.ts:5-9` 描述的回路：

```
prompt_author → 角色节点 → teammate（继承父工具面，看得见 prompt_author）→ prompt_author → …
```

外部印证：

- OWASP §8 Multi-Server Isolation：「Treat each MCP server as an **untrusted, independent security domain**. Prevent tool descriptions from one server from referencing or modifying the behavior of tools from another server.」——继承的工具面本质上把"独立安全域"合并了。
- OWASP §2 提到 **Tool Shadowing / Cross-Origin Escalation**：一个域的描述可以改变 agent 对另一个域工具的行为。继承面越宽，可被 shadow 的边界越大。
- 上游 DSH 自己在 `dsh-tools` 的 `view(scope)` 文档（`index.d.ts:625-648`）里把这条陷阱写成了**警告**：「Once presets moved them onto the agent plane they became an ANCESTOR contribution, so a child's filter silently stopped constraining anything it was given.」——这是"以为限制了、其实没限制"的经典形态。

**关于 `agentPreset` 的可行性判断**（见 §1.3）：DSH 提供了 `agentPreset` 作为"独立 preset，不继承父上下文"的杠杆，但它要求 provider `capabilities.agentPreset && !inheritsParentContext`。本插件的 `spawn` provider 继承父上下文，**所以这条原生路径今天走不通**。这是必须向用户报告的能力缺口，不能假装已有。

### 2.5 结论：哪些结论有出处，哪些是推导

| 结论 | 出处 |
|---|---|
| 工具越多，选择准确率越低，退化从 25–50 开始 | SixDegree 实测（§2.1a） |
| 短名单提升下游选择准确率，中等难度差 30pp | arXiv:2605.24660（§2.1b） |
| 规模扩大时 confusion gap 即使完美检索也存在 | arXiv:2606.17519（§2.1c） |
| 技能库扩大时**选择失败**是主因，上下文膨胀不是 | arXiv:2605.24050（§2.1d） |
| 最小权限、授权在模型之外执行 | OWASP MCP Cheat Sheet §1/§12（§2.2） |
| 何时把动作提升为独立工具 | Anthropic `agent-design.md`（§2.2） |
| progressive disclosure 三层 + 互斥上下文分开存放 | Anthropic Skills 文章（§2.3） |
| 工具继承导致自指回路 | **本仓库 `workflow/guard.ts:5-9`** + OWASP §8（§2.4） |
| **「角色专用 skill 应放 `agents/<role>/skill/`」的具体目录形状** | **未找到权威资料，以下为推导**（§3） |
| **`ToolGrant` / `SkillGrant` 的具体类型形状与失败语义** | **未找到权威资料，以下为推导**（§4） |
| **"共享物不含角色段、专用物必含角色段"的可测试不变式** | **未找到权威资料，以下为推导**（§3.2 / §7） |
| **四层（全局/pack/角色/临时）的层数选择** | **未找到权威资料，以下为推导**；Anthropic 的三层是 skill *内部*的披露层级，不是作用域层级，不可直接套用 |

---

## 3. 目录分层设计

### 3.1 完整目录树

```
D:\DSH\projects\dsh-comfyui-chenxin\
├── AGENTS.md
├── skills/                                    # ══ L0 全局 skill-A（DSH 注册，skill 工具可载）
│   ├── camera-image/SKILL.md                  #    三个 camera-* 保持全局：它们服务"用户直接跑图"
│   ├── camera-video/SKILL.md                  #    不属于任何模型的提示词生成流程
│   └── camera-multiview/SKILL.md
│
└── plugins/prompt-forge/
    ├── src/
    │   ├── plugin/index.ts                    # 14 个工具的唯一注册点（:85-98）
    │   │
    │   ├── kernel/                            # ══ L0 全局：换模型不用改的机械
    │   │   ├── llm/                           #    transport / subagent-v2 / subagent-tool-runner
    │   │   ├── workflow/                      #    engine.ts / types.ts / guard.ts
    │   │   ├── steps/                         #    retry-parse / parallel / fan-out / task-text
    │   │   ├── stage/  envelope/  safety/  store/  resources/
    │   │   └── grants/                        # ★★ 新增：授权的唯一真源
    │   │       ├── types.ts                   #    ToolGrant / SkillGrant / RoleGrants / GrantSet
    │   │       ├── resolve.ts                 #    三层并集 + deny 优先（纯函数，零 IO）
    │   │       ├── validate.ts                #    加载期 fail-fast（未知名/跨 pack 引用/重名）
    │   │       └── enforce.ts                 #    运行时：全局 ToolGuard + 角色 prompt 过滤
    │   │
    │   ├── packs/                             # ══ L1 pack 共享 + L2 角色专用
    │   │   ├── anima/
    │   │   │   ├── pack.ts                    #    ModelPack 实现（含 grants 声明）
    │   │   │   ├── dialect/  pipeline/  audit/  knowledge/  styles/
    │   │   │   └── agents/
    │   │   │       ├── index.ts               #    AgentTeam 装配：把每个角色 dir 汇成 roles 表
    │   │   │       ├── _shared/               # ★ L1：pack 内共享（下划线前缀 = 非角色）
    │   │   │       │   ├── persona-base.ts    #    共享人设前缀
    │   │   │       │   ├── rules-common.ts    #    共享规则（输出纪律、禁用词、长度上限）
    │   │   │       │   └── grants.ts          #    pack 级 ToolGrant/SkillGrant 常量
    │   │   │       ├── writer/                # ★ L2：角色专用（目录名 = RoleId）
    │   │   │       │   ├── index.ts           #      AgentRole 定义（persona/rules/blocks/tools/skills）
    │   │   │       │   ├── persona.ts
    │   │   │       │   ├── rules.ts
    │   │   │       │   ├── grants.ts          #      角色专用授权（覆盖/收窄 pack 级）
    │   │   │       │   └── skill/             #      ★ 角色专用 skill-B（prompt 片段）
    │   │   │       │       ├── tag-order.md   #      标签权重序
    │   │   │       │       └── char-budget.md #      1200 字符上限的分配规则
    │   │   │       ├── auditor/  repairer/  enrich/  author/
    │   │   │       └── captain/
    │   │   ├── h3/
    │   │   │   ├── pack.ts  dialect/  pipeline/  audit/  knowledge/  checkpoint/
    │   │   │   └── agents/
    │   │   │       ├── index.ts
    │   │   │       ├── _shared/
    │   │   │       │   ├── persona-base.ts
    │   │   │       │   ├── rules-common.ts    #    分镜纪律、时长约束
    │   │   │       │   └── grants.ts
    │   │   │       ├── script-analyst/  beat-director/  writer/
    │   │   │       │   ├── index.ts  persona.ts  rules.ts  grants.ts
    │   │   │       │   └── skill/             #    如 shot-grammar.md / sound-cue.md
    │   │   │       ├── continuity-auditor/  shot-repairer/
    │   │   └── _template/                     #    新模型脚手架（含空 _shared/ 与示例角色）
    │   │
    │   └── tools/                             # ══ L0 全局：14 个对外薄壳
    │       ├── prompt-author.ts  prompt-compile.ts  prompt-audit.ts
    │       ├── prompt-expand.ts  prompt-reverse.ts  prompt-feedback.ts
    │       ├── profile-list.ts   style-save.ts
    │       ├── h3-rating-gate.ts              #    共享错误串（非工具）
    │       └── (catalog-*.ts, minimax-scenario.ts, style-list.ts 迁至 packs/*/tools/)
    │
    ├── assets/
    │   ├── shared/                            # ══ L0 数据：跨 pack
    │   │   ├── style-presets/                 #    82 个预设（applies_to 分流）
    │   │   ├── profiles/                      #    profile 库
    │   │   └── knowledge/                     #    resolveKnowledgePath 的第一级
    │   └── packs/
    │       ├── anima/
    │       │   ├── knowledge/anima-prompt-v1/ #    tag-catalog.sqlite（FTS5，~1.39M 行）
    │       │   └── skills/                    # ★ L1：pack 内共享 skill-B
    │       │       ├── tag-weights.md
    │       │       └── artist-conventions.md
    │       └── h3/
    │           ├── knowledge/
    │           └── skills/
    │               ├── shot-grammar.md
    │               └── continuity-rules.md
    │
    └── temp/                                  # ══ L3 临时 / 一次性（不注册、不可 grant）
        ├── runtime/.workflow_cache/           #    引擎缓存
        └── scratch/                           #    角色临时产物（生命周期 = 一次 run）
```

### 3.2 每层放什么、为什么，以及**可机械校验的不变式**

#### 分层判据（三条，逐层收紧）

| 层 | 判据（"这段东西换一个模型 / 换一个角色还要不要？"） | 允许被谁读 |
|---|---|---|
| **L0 全局** | 换模型**且**换角色都不改 | 所有角色 + 顶层 |
| **L1 pack 共享** | 换模型要改，换角色不改 | 该 pack 的全部角色 + 该 pack 的顶层 |
| **L2 角色专用** | 换角色要改 | **仅该角色** |
| **L3 临时** | 一次 run 内有效 | 仅该 run 的产物消费者（不参与授权） |

#### ★ 不变式（这是本设计能落地的关键）

> **I1（共享物无角色段）**：任何声明为 `scope: 'global'` 或 `scope: 'pack'` 的 tool / skill，其路径中**不得出现**任何 `RoleId` 段。
>
> **I2（专用物必含角色段）**：任何声明为 `scope: 'role'` 的 tool / skill，其路径中**必须出现**与 `grant.role` 完全相同的段，且该段是**最后一个**语义段（例如 `agents/writer/skill/tag-order.md` 中的 `writer`）。
>
> **I3（下划线前缀 = 非角色）**：`_shared/`、`_template/` 等下划线开头的段**永不**被解析为 `RoleId`。这条让"共享"在目录名层面就与"角色"区分开，而不是靠约定。

I1 + I2 + I3 合起来给出一个**单向可判定**的规则：**看路径就知道作用域，看作用域就知道路径**。§7 的测试直接校验这三条。

> **为什么这样分（而非"工具一个目录、技能一个目录"）**：工具与技能在**载体**上天然不同（tool = TypeScript 模块，必须被 `ctx.tools.register` 注册；skill-B = Markdown 片段，由插件读入 prompt）。把它们塞进同一个目录既不合法也不自然。真正需要对齐的是**作用域轴**：两者都按 L0/L1/L2 三级存放，且共用同一套"路径 ↔ 作用域"不变式。所以：
>
> - **载体分开**：`src/**` 放 tool 代码与 skill 的加载器；`assets/**` 放 skill 的 Markdown 正文与知识资产。
> - **作用域对齐**：`agents/_shared/` ↔ `assets/packs/<id>/skills/`（L1）；`agents/<role>/` ↔ `agents/<role>/skill/`（L2）。
>
> 角色专用 skill 放 `agents/<role>/skill/` 而不是 `assets/packs/<id>/skills/<role>/`，理由是：**角色的 persona / rules / grants / skill 四者必须同生共死**——删一个角色就删一个目录，不会留下孤儿资产。pack 共享 skill 放 `assets/` 是因为它和知识库同属"数据"，且 `resolveKnowledgePath` 已经在 `assets/` 下解析（`model-pack-architecture.md:211-228`）。

#### L0 全局：放什么

- `src/kernel/**`：换模型不改的机械（llm / workflow / steps / stage / envelope / safety / store / resources / **grants**）。
- `src/tools/**`：14 个工具里**语义与模型无关**的那 8 个（见 §1.4 表）。
- `assets/shared/**`：`style-presets/`（82 个，靠 `applies_to` 分流）、`profiles/`、`knowledge/` 第一级。
- `skills/**`（根）：3 个 `camera-*` SKILL.md。

**为什么 camera-* 是全局**：它们服务的是"用户直接要一张图 / 一段视频"的场景，走的是 CLI（`AGENTS.md` §1 路由表），**不经过任何 pack 的角色**。把它们下沉到 pack 会让"我想跑个图"必须先选模型 pack——这是错的抽象。

#### L1 pack 共享：放什么

- `packs/<id>/agents/_shared/`：该模型所有角色共享的人设前缀、规则、pack 级 grant 常量。
- `packs/<id>/`（其余子目录）：`dialect/` / `pipeline/` / `audit/` / `knowledge/` / `styles/` —— 按 `model-pack-architecture.md:130-209` 已有设计。
- `packs/<id>/tools/`（新增）：从 `src/tools/` 下沉的模型专属工具（`catalog_*` 归 anima、`minimax_scenario` 归 h3）。
- `assets/packs/<id>/skills/`：该模型所有角色共享的 skill-B。
- `assets/packs/<id>/knowledge/`：该模型的知识资产。

**为什么 `_shared` 不叫 `common` 或 `shared`**：下划线前缀让 I3 成立——解析器可以无条件跳过 `_` 开头的段，不必维护"哪些名字不是角色"的白名单。白名单会随角色增删漂移，前缀不会。

#### L2 角色专用：放什么

- `packs/<id>/agents/<role>/index.ts`：`AgentRole` 定义。
- `packs/<id>/agents/<role>/persona.ts` / `rules.ts`：该角色独有的人设与规则。
- `packs/<id>/agents/<role>/grants.ts`：该角色的 grant 声明（**收窄** pack 级，不能扩宽——见 §4.3）。
- `packs/<id>/agents/<role>/skill/*.md`：该角色独有的 skill-B 片段。

**为什么 persona 也要按角色分目录**：`model-pack-architecture.md:368-398` 已经论证过 anima writer 与 h3 writer 的 persona「没有一句可以共享」。现状 `agents/{author,enrich,writer,auditor,repairer}.ts` 是**平铺文件**，一个角色一个文件。改成**一角色一目录**的收益：
1. 角色专用 skill 有地方放（平铺文件放不下一个目录）。
2. 删角色 = 删一个目录（`rm -rf agents/writer/`），不留孤儿 skill。
3. I2 不变式可以直接用"路径含角色段"判定，不必维护映射表。

#### L3 临时：放什么

- `temp/runtime/.workflow_cache/`：引擎缓存（每次 run 写 1 个 json，随 temp 清理）。
- `temp/scratch/`：角色临时产物。

**L3 的特殊规则**：
- **不注册为工具、不注册为 skill**——它不参与授权体系，`GrantSet` 里永远不可能出现 L3 名字。
- 若某角色需要写临时文件，它得到的是**能力**（一个受限的写目录），不是**工具**。当前角色只有 `runRole(taskText) → Promise<string>`（`workflow/types.ts:22`），没有文件工具，所以 L3 实际上只被插件自身使用。
- **保留 L3 的理由**：明确"这里的东西不参与授权"，防止未来有人把 scratch 目录当 pack 资产引用。

### 3.3 工具与 skill 分别怎么放：一张对照表

| 维度 | tool | skill-B（pack 角色技能） | skill-A（DSH SKILL.md） |
|---|---|---|---|
| 载体 | TS 模块 | Markdown 片段 | Markdown + frontmatter |
| L0 位置 | `src/tools/` | （无：全局 skill 就是 skill-A） | `skills/<name>/` |
| L1 位置 | `src/packs/<id>/tools/` | `assets/packs/<id>/skills/` | 无（DSH 不支持 pack 层，见 §4.5） |
| L2 位置 | `src/packs/<id>/agents/<role>/tools/` | `src/packs/<id>/agents/<role>/skill/` | 无（DSH 不支持角色层，见 §4.5） |
| 注册方式 | `ctx.tools.register(defineTool(...))` | 插件读文件拼进角色 prompt | `skills.registerProvider(...)` |
| 授权载体 | `ToolGrant` | `SkillGrant` | `SkillGrant`（`kind: 'dsh-skill'`） |
| 强制执行点 | `ToolGuard`（模型之外，单调） | prompt 组装（不注入 = 看不见） | `ctx.skills.list({ scope })`（原生） |
| 失败语义 | 拒绝执行 + 明确 reason | 加载期 fail-fast | 见 §4.5 的能力缺口 |

**注意一个不对称**：tool 的强制执行在**模型之外**（`ToolGuard` 单调拒绝），skill 的强制执行在**模型之内**（不注入就看不见）。这不是设计缺陷，而是载体决定的——skill 本来就是"指令"，它没有可拦截的执行点。所以 skill 的隔离强度**低于** tool，必须在文档里写明，不能宣称等价。

### 3.4 skill-A 的边界（对 `:809` 的回应）

- skill-A 的注册发生在 preset mount 时（`loader.js:405`），落在 **preset 层**。子 agent 的 scope chain 包含 preset 层，所以**每个 teammate 天然看得见全部 3 个 camera-* 技能**。
- 按 `skill-index.ts:349-360`，要做出"角色层 skill-A"需要**在角色 scope 内注册一个 provider**。这要求插件在子 agent 创建时拿到它的 scoped context——**当前 seam 不提供**（`subagent-v2.ts:38-52` 无 composition hook）。详见 §4.5。
- 因此本设计对 skill-A 的立场是：**声明 + 校验 + 报告缺口**，不假装已有隔离。真正需要"角色看不见 camera-*"时，正确做法是**不用 teammate 形态**，而不是在 prompt 里写"别看"。

---

## 4. 授权模型

### 4.1 类型定义（`src/kernel/grants/types.ts`）

```ts
// ─────────────────────────────────────────────────────────────
// 作用域轴：与目录分层一一对应（§3.2 的 I1/I2/I3）
// ─────────────────────────────────────────────────────────────
export type GrantScope = 'global' | 'pack' | 'role';

/** pack id 与 role id 都走 kebab-case，与 DSH 的 SKILL_NAME 规则一致（skill-index.ts:39） */
export type PackId = string & { readonly __brand: 'PackId' };
export type RoleId = string & { readonly __brand: 'RoleId' };

/** 工具名：与 ctx.tools.register 的名字逐字相同（14 个见 §1.4） */
export type ToolName = string & { readonly __brand: 'ToolName' };

// ─────────────────────────────────────────────────────────────
// ToolGrant：能力授权
// ─────────────────────────────────────────────────────────────
export interface ToolGrant {
  /** 工具名。必须在注册表里存在，否则加载期 fail-fast */
  readonly tool: ToolName;
  /**
   * 授权来源层。决定这个 grant 由谁声明、由谁可以撤销：
   * - 'global'：kernel 提供的基线，任何 pack/role 都不能移除
   * - 'pack'  ：pack 声明，该 pack 全部角色继承
   * - 'role'  ：角色声明，仅该角色
   */
  readonly scope: GrantScope;
  /** 声明者。'global' 时省略；'pack' 时为 pack id；'role' 时为 `${packId}/${roleId}` */
  readonly declaredBy?: string;
  /**
   * 可选：该工具只能在这些角色下调用（显式收窄，主要用于把
   * 一个 pack 共享工具锁死在特定角色）。省略 = 不限角色。
   */
  readonly onlyRoles?: readonly RoleId[];
  /** 人类可读的授权理由。必填——防止"抄一行 grant 不知道自己为什么需要" */
  readonly reason: string;
}

// ─────────────────────────────────────────────────────────────
// SkillGrant：指令授权（两种 kind，见 §3.3）
// ─────────────────────────────────────────────────────────────
export interface SkillGrant {
  /**
   * - 'pack-skill' ：pack 自有的 skill-B 片段（Markdown）
   * - 'dsh-skill'  ：DSH 注册的 SKILL.md（skill-A），用 name 引用
   */
  readonly kind: 'pack-skill' | 'dsh-skill';
  /** kind='pack-skill' 时为相对 pack 根的路径；kind='dsh-skill' 时为 SKILL.md 的 name */
  readonly ref: string;
  readonly scope: GrantScope;
  readonly declaredBy?: string;
  readonly onlyRoles?: readonly RoleId[];
  /**
   * 注入方式：
   * - 'always'  ：每次组装角色 prompt 都注入全文
   * - 'lazy'    ：只注入摘要行（description），角色需要时再显式要求展开
   * lazy 是默认，理由是 token 成本（§1.1 实测 50 KB ≈ 15K tokens）
   */
  readonly inject?: 'always' | 'lazy';
  /** 摘要行，inject='lazy' 时进 prompt。上限 200 字符（见 §4.6） */
  readonly summary?: string;
  readonly reason: string;
}

// ─────────────────────────────────────────────────────────────
// 三层声明 + 解析结果
// ─────────────────────────────────────────────────────────────
/** 任一层的声明集合 */
export interface GrantDeclaration {
  readonly tools?: readonly ToolGrant[];
  readonly skills?: readonly SkillGrant[];
  /**
   * 显式拒绝。优先级高于任何 allow（含 global）。
   * 这是唯一能让下层收窄上层的机制。
   */
  readonly denyTools?: readonly ToolName[];
  readonly denySkills?: readonly string[];
}

/** 解析后的、某个角色实际拥有的能力面 */
export interface RoleGrants {
  readonly pack: PackId;
  readonly role: RoleId;
  readonly tools: ReadonlySet<ToolName>;
  readonly skills: readonly ResolvedSkill[];
  /** 解析过程的留痕，进 envelope.observability（model-pack-architecture.md:330-341） */
  readonly trace: readonly GrantTraceEntry[];
}

export interface ResolvedSkill {
  readonly kind: 'pack-skill' | 'dsh-skill';
  readonly ref: string;
  readonly inject: 'always' | 'lazy';
  readonly summary?: string;
  /** 解析出的绝对路径（pack-skill）或 DSH name（dsh-skill） */
  readonly resolved: string;
}

export interface GrantTraceEntry {
  readonly source: GrantScope;
  readonly action: 'allow' | 'deny';
  readonly name: string;
  readonly reason: string;
}
```

### 4.2 三层解析：并集 + deny 优先（`resolve.ts`，纯函数）

```ts
export function resolveRoleGrants(input: {
  pack: PackId;
  role: RoleId;
  /** L0：kernel 提供的基线（不可被下层移除，只能被 deny 显式拒绝——见下方说明） */
  global: GrantDeclaration;
  /** L1：pack 级声明 */
  packDecl: GrantDeclaration;
  /** L2：角色级声明 */
  roleDecl: GrantDeclaration;
}): RoleGrants;
```

解析规则（**顺序敏感，必须按此实现**）：

1. `tools = ∅`，`skills = []`，`trace = []`。
2. 并入 `global.tools` 中 `scope === 'global'` 且（`onlyRoles` 未设 或 含本角色）的项 → `trace.allow`。
3. 并入 `packDecl.tools` 中 `scope === 'pack'` 且通过 `onlyRoles` 过滤的项 → `trace.allow`。
4. 并入 `roleDecl.tools` 中 `scope === 'role'` 且 `declaredBy === \`${pack}/${role}\`` 的项 → `trace.allow`。
5. **依次**应用 `global.denyTools` → `packDecl.denyTools` → `roleDecl.denyTools`，从集合中移除并记 `trace.deny`。
6. skills 同 2–5，但按 `ref` 去重（同一 ref 多次声明时**最具体的作用域胜出**，即 role > pack > global，用于覆盖 `inject` / `summary`）。

**关于"global 能否被 deny"的裁决**：**可以**。理由：`prompt_author` 是全局工具，但**角色绝不能调用它**（自指回路，`guard.ts:5-9`）。如果 global 不可 deny，我们就必须为 `prompt_author` 造一个例外，例外会扩散。所以规则是：**global 提供默认可用性，任何层都可以显式 deny；deny 是唯一的向下收窄通道。**

> 与 DSH `ToolGuard` 的同构性：`index.d.ts:481-489` 明确「guards have no allow result… listener ordering cannot turn a denial back into permission」。我们的 `deny 优先` 是同一语义的声明式版本——**没有任何声明能把一个 deny 变回 allow**。

### 4.3 收窄方向约束（防越权）

**硬规则**：`roleDecl` **不得引入** `packDecl` / `global` 里没有的工具。即角色的 grant 只能：

- 继承（pack 给了就自动有）
- 用 `denyTools` 收窄
- 用 `onlyRoles` 让某个 pack 工具只对特定角色开放

**不得**：

- 在 `roleDecl.tools` 里出现 `scope: 'role'` 但**没有在 `packDecl` 声明过该类工具**的情况——这条要放宽一点：`scope: 'role'` 的 grant 允许直接出现（因为角色专用工具本来就只在角色目录里），但**必须**满足 I2（路径含角色段），且工具本身必须在 `packs/<id>/agents/<role>/tools/` 下注册。

这样越权的两种形态都被堵住：
- **横向越权**（角色 A 拿到角色 B 的专用工具）：I2 + `declaredBy` 精确匹配，A 的 grant 里写不出 B 的路径。
- **纵向越权**（角色拿到 pack/global 都没给的工具）：`scope: 'role'` 的 grant 必须能解析到角色自己目录下的注册，否则 fail-fast。

### 4.4 运行时校验：三个执行点，全部 fail-fast 或单调拒绝

#### 执行点 1：加载期静态校验（`validate.ts`）——**fail-fast，不是静默过滤**

```ts
export function validateGrants(input: {
  pack: ModelPack;
  registeredTools: ReadonlySet<ToolName>;   // ctx.tools 里的真实注册名
  packSkillRoot: string;                     // assets/packs/<id>/skills/
  roleSkillRoots: ReadonlyMap<RoleId, string>;
}): void;  // 抛 GrantValidationError，绝不在坏声明上继续启动
```

必查项（每项对应一条可测的不变式）：

| 检查 | 违反时 | 依据 |
|---|---|---|
| grant 里的 `tool` 在 `registeredTools` 中存在 | 抛 `unknown_tool_grant`，列出已知名 | DSH `restrict()` 同语义：`index.d.ts:602-609`「unknown names … fail」 |
| `scope: 'role'` 的 tool 注册在 `packs/<id>/agents/<role>/tools/` 下 | 抛 `role_tool_outside_role_dir`（I2） | §3.2 I2 |
| `scope: 'global' \| 'pack'` 的路径不含任何 `RoleId` 段 | 抛 `shared_grant_inside_role_dir`（I1） | §3.2 I1 |
| `pack-skill` 的 `ref` 文件存在且非空 | 抛 `missing_skill_file` | 参照 `assertKnowledge`（`model-pack-architecture.md:400-421`） |
| `dsh-skill` 的 `ref` 在 `ctx.skills.list({ scope })` 里存在 | 抛 `unknown_dsh_skill` | `skill-index.ts:473` |
| 同一角色同一 `ref` 的 `inject` 冲突 | 抛 `conflicting_skill_inject` | 防歧义 |
| `roleDecl` 引用了 `packs/other/` 下的路径 | 抛 `cross_pack_reference` | `model-pack-architecture.md:99-113` 硬约束 B |
| `reason` 为空 | 抛 `missing_grant_reason` | §4.1 设计要求 |
| `summary` 超过 200 字符 | 抛 `summary_too_long` | §4.6 token 预算 |

**为什么是 fail-fast 而不是静默过滤**：静默过滤会让"我声明了但没生效"变成不可见故障——这正是 `index.d.ts:625-648` 记录的祖先陷阱的成因（"a child's filter **silently** stopped constraining anything"）。DSH 自己选择了抛错（`restrict()` 对未知名抛错），我们沿用。

#### 执行点 2：角色 prompt 组装期（`enforce.ts` 的 `buildRolePrompt`）

```ts
export function buildRolePrompt(input: {
  grants: RoleGrants;
  pack: ModelPack;
  role: AgentRole;
  taskText: string;
}): { system: string; user: string; injectedSkills: readonly string[] };
```

- 只把 `grants.skills` 里 `inject === 'always'` 的片段**全文**注入 system。
- `inject === 'lazy'` 的只注入一行 `- <name>: <summary>`，并附一句「需要时说明要展开哪个」。
- **不在 grants 里的 skill 文件根本不被读**——这是"看不见"的实现方式，也是唯一在模型内有效的隔离。
- 返回 `injectedSkills` 用于 trace，进 `PackOutcome.observability`。

#### 执行点 3：运行时工具拒绝（`enforce.ts` 的 `installRoleToolGuard`）

这是**当前唯一能做到"模型之外"的强制执行**。利用 `index.d.ts:622` 的 `guard()`：

```ts
export function installRoleToolGuard(ctx: Context): () => void {
  // 角色身份登记表：teammate childId → 该角色的 RoleGrants
  const roleByChildId = new Map<string, { pack: PackId; role: RoleId; allowed: ReadonlySet<ToolName> }>();

  const dispose = ctx.tools.guard((exec) => {
    const agentId = exec.agent?.id;              // index.d.ts:206-207 / :242-243
    if (agentId === undefined) return undefined;  // 顶层调用，不干预
    const entry = roleByChildId.get(String(agentId));
    if (entry === undefined) return undefined;    // 未知子 agent（见下方风险说明）
    if (entry.allowed.has(exec.name as ToolName)) return undefined;
    return `tool_not_granted：角色 ${entry.pack}/${entry.role} 未获授权使用 ${exec.name}。`
         + `可用：${[...entry.allowed].sort().join(', ') || '(无)'}。`;
  });

  return () => { roleByChildId.clear(); dispose(); };
}
```

**为什么这个方案今天就能用**（三条依据）：

1. `guard()` 在**普通 ctx** 上注册 = 全局生效（`index.d.ts:622` doc：「A plain-context guard applies globally」）。
2. guard 收到 `exec.agent`（`index.d.ts:206-207`：「The agent on whose behalf the call runs (set by the agent loop)」），所以能按 agent 身份分流。
3. guard 是**单调的**（`index.d.ts:481-489`）：任何 listener 都不能把 deny 变回 allow。这保证角色无法通过提示注入绕过。

**必须先验证的风险（诚实标注）**：`SubagentActivation.childId`（`dsh-subagent-types.ts:50-52`）是在 `startActivation` 的返回里给出的，而子 agent 的第一轮 turn 可能已经开始。因此 `roleByChildId` 的填充与子 agent 首次工具调用之间存在**潜在竞态**。三种处置，按优先级：

- **(a) 优先**：在 `WorkflowEngine.resolveRunner`（`engine.ts:196-209`）里，拿到 activation 后**立即**登记，再 `await` 结果。`engine.ts:115-185` 的 `run<T>` 已经是 async，插入点自然。
- **(b) 兜底**：未知 `agentId` 时**fail-open**（`return undefined`）。理由：顶层合法调用也可能是子 agent（如 critic），fail-closed 会误伤。代价是竞态窗口内角色可越权——必须记 advisory。
- **(c) 加固**：若 (a) 的时序不可靠，改用"角色任务文本带不可伪造前缀 + 插件侧不依赖 agentId"的方案，但那会退化成 prompt 级隔离，强度下降。

**必须在报告里写清楚**：执行点 3 的强度依赖 (a) 的时序，而 (a) 尚未实测。这是本设计**唯一未经运行验证的假设**。

#### 关于 `restrict()` 的正确用法（若将来拿到角色 scope）

若未来 seam 提供了 composition hook，让插件能在子 agent 的 scope 内执行，则改用：

```ts
// 在子 agent 的 scoped ctx 内（agent.ctx）
ctx.tools.restrict({ allow: [...grants.tools] });
```

**但必须知道祖先陷阱**（`index.d.ts:625-648`）：限制只作用于**继承来的**层。本插件的 14 个工具注册在 preset 层（`src/plugin/index.ts:85-98`），preset 层正是子 agent 的**祖先**，所以限制**会**生效。反过来，如果将来把工具注册下沉到 `agent.ctx`，限制就会失效——那时必须改用 `guard`。这个切换点要写进 ADR。

### 4.5 失败语义总表

| 场景 | 时机 | 行为 | 可观测 |
|---|---|---|---|
| grant 引用未知工具 | 加载期 | **抛错**，pack 拒绝加载 | `GrantValidationError.code = 'unknown_tool_grant'` |
| grant 路径违反 I1/I2 | 加载期 | **抛错** | `shared_grant_inside_role_dir` / `role_tool_outside_role_dir` |
| 跨 pack 引用 | 加载期 | **抛错** | `cross_pack_reference` |
| skill 文件缺失 | 加载期 | **抛错** | `missing_skill_file` |
| 角色调用未授权工具 | 运行时 | **拒绝执行**，返回 reason 字符串给模型 | `tool_not_granted`（进 envelope.advisories） |
| 角色尝试加载未授权 skill-B | 运行时 | **看不见**（未被注入，也不在清单里） | `injectedSkills` 列表可审计 |
| 角色尝试 `skill` 工具加载未授权 skill-A | 运行时 | **当前拦不住**（见下） | 记 advisory `dsh_skill_scope_unsupported` |
| 角色调用 `prompt_author` | 运行时 | **拒绝**（`prompt_author` 的 global grant 被所有角色 deny） | 复用 `nested_workflow_refused`（`prompt-author.ts:1084-1092`） |
| 未知 agentId | 运行时 | fail-open + advisory | `unknown_agent_role` |
| grant 的 `reason` 为空 | 加载期 | **抛错** | `missing_grant_reason` |

#### 能力缺口（必须向用户报告，不得声称已实现）

**缺口 G1：skill-A 无法按角色隔离。**

- 事实：`skills.registerProvider` 把技能注册进**调用方 scope 的层**（`skill-index.ts:349-360`）。本插件的注册发生在 preset mount（`loader.js:405`），落 preset 层。子 agent 的 scope chain 包含 preset 层 → **每个 teammate 都看得见全部 3 个 camera-* 技能**。
- 要做角色级 skill-A，需要**在角色 scope 内注册 provider**，即在子 agent 创建时执行插件代码。当前 seam 的 spec 字段是 `{ provider, label, name?, prompt, parent, signal, delivery, outputSchema?, agentOptions? }`（`subagent-v2.ts:38-52`）——**没有 composition hook**。
- `agentPreset` 是 DSH 的原生杠杆（`dsh-subagent-types.ts:142-153`），但要求 provider `capabilities.agentPreset && !inheritsParentContext`；本插件的 `spawn` 继承父上下文（`guard.ts:5-9` 的成因），**故不可用**。
- **处置**：Phase 1 只对 skill-B 做真实隔离；对 skill-A 出 advisory `dsh_skill_scope_unsupported`，并在文档写明"角色能看见 camera-* 技能，但那些技能与本任务无关"。**不要**在 prompt 里写"不要加载 camera-*"——那是模型内的软约束，与 §2.2 的"授权必须在模型之外"直接冲突。

**缺口 G2：`restrict()` 对未注册的 scoped 工具无效。**

- 事实：`index.d.ts:471-480`「Restrictions intersect and **do not affect scoped registrations**」。
- 含义：若某角色专用工具注册在 `agent.ctx`（scoped registration），`restrict()` 拦不住它——但**只有那个 agent 自己看得见**，所以不构成越权。这条是提醒：不要把"角色专用工具"注册在 preset 层再靠 restrict 拦，那会漏。

### 4.6 token 成本控制

**预算（按 §1.1 与 §2.1 的实测）**：

| 项 | 上限 | 理由 |
|---|---|---|
| 单个角色 `inject: 'always'` 的 skill-B 总量 | **≤ 4 KB**（≈1.2K tokens） | 一个角色 prompt 的指令部分不应超过其输出长度的 2× |
| pack 共享 skill-B（`inject: 'lazy'` 摘要） | 每行 **≤ 200 字符** | 与 `ToolChoiceConfusion` 的「~200 tokens per tool description」同量级 |
| 单个角色注入的全部 skill（always + lazy 摘要） | **≤ 6 KB** | 留 3× 余量给 persona/rules/blocks |
| 每角色可见 skill 数量 | **≤ 8** | arXiv:2605.24050 的 shadowing 效应随库增大；8 是"远低于 202 阈值"的保守值 |

**三条实现规则**：

1. **默认 `lazy`，例外 `always`**。`inject` 缺省值必须是 `'lazy'`（§4.1）。要让某片段 `always`，必须在 `reason` 里写清为什么它的摘要不够。
2. **角色专用 skill 永不与 pack 共享 skill 混放**（§3.2 的目录分离）。这是 progressive disclosure 在**作用域层面**的应用——Anthropic 的"互斥上下文分开存放"（§2.3）指的是同一件事，只是我们在目录层做了它。
3. **加载期强制预算**：`validate.ts` 累计每个角色的 `always` 字节数，超 4 KB 抛 `skill_budget_exceeded`。**预算必须可执行，不能只写在文档里**——否则第一个赶工的人就会破例。

**成本对比（当前 vs 设计后）**：

- 现状：角色是 teammate，继承父工具面（14 个工具 schema 全在），persona 是 `agents/*.ts` 里的字符串常量，**无任何 skill 注入**。
- 设计后：角色工具面收窄到 `RoleGrants.tools`（anima writer ≈ 1 个 `catalog_search`），skill 注入 ≤ 6 KB。
- **净效果**：工具 schema 从 14 → 1（省掉约 13 × 200 tokens ≈ 2.6K tokens），skill 增加 ≤ 6 KB（≈1.8K tokens）。**净节省约 0.8K tokens/角色，但换来的是"角色看不见不该用的工具"**——这才是真正的收益，token 只是持平。

> 诚实说明：**分层不是为了省 token**。按 §2.1a，14 个工具远在退化阈值以下，省下的 token 也很有限。分层的主要收益是**越权面收窄**与**规模可持续性**（新增 Kling pack 不放大 anima 角色的选择面）。如果对外只讲"省 token"，会被实测数据打脸。

---

## 5. 角色声明示例

三个角色，展示共享与专用的差异。`anima writer` 与 `anima auditor` 同 pack（共享部分相同），`h3 writer` 跨 pack（共享部分全不同）。

### 5.1 anima writer

```ts
// src/packs/anima/agents/writer/index.ts
import type { AgentRole } from '../../../../kernel/packs/types';
import { PACK_TOOL_GRANTS, PACK_SKILL_GRANTS } from '../_shared/grants';
import { persona } from './persona';
import { rules } from './rules';
import { WRITER_TOOL_GRANTS, WRITER_SKILL_GRANTS } from './grants';

export const writerRole: AgentRole = {
  id: 'writer' as RoleId,
  name: 'anima writer',
  persona: persona,               // 本角色独有（§model-pack-architecture.md:368-398 论证过不可共享）
  rules: rules,
  outputSchema: { $ref: 'anima/writer-output' },
  blocks: (ctx) => [/* tag 权重序、字符预算等 DataBlock */],

  // ── 授权：pack 级（继承）+ 角色级（追加/收窄）─────────────────
  tools: [
    ...PACK_TOOL_GRANTS,        // 继承 anima 的 pack 共享工具
    ...WRITER_TOOL_GRANTS,      // 角色专用
  ],
  skills: [
    ...PACK_SKILL_GRANTS,       // 继承 anima 的 pack 共享 skill（lazy）
    ...WRITER_SKILL_GRANTS,     // 角色专用 skill
  ],
};
```

```ts
// src/packs/anima/agents/_shared/grants.ts —— pack 级（anima 全部角色共享）
export const PACK_TOOL_GRANTS: readonly ToolGrant[] = [
  {
    tool: 'catalog_search' as ToolName,
    scope: 'pack',
    declaredBy: 'anima',
    reason: 'anima 角色需要确定性检索词表证据（canonical/alias/fuzzy），避免在 prompt 里注入整张词表',
  },
];

export const PACK_SKILL_GRANTS: readonly SkillGrant[] = [
  {
    kind: 'pack-skill',
    ref: 'tag-weights.md',                 // → assets/packs/anima/skills/tag-weights.md
    scope: 'pack',
    declaredBy: 'anima',
    inject: 'lazy',
    summary: 'Anima 标签权重序：identity < artist < appearance < pose < expression < framing < scene < mood',
    reason: '所有 anima 角色写出的 tag 序列都必须遵守同一权重序，否则 compile/audit 会重排',
  },
  {
    kind: 'dsh-skill',
    ref: 'camera-image',                   // SKILL.md 的 name（skill-index.ts:39 kebab-case）
    scope: 'pack',
    declaredBy: 'anima',
    inject: 'lazy',
    summary: '把 Anima 提示词落到 ComfyUI 出图（本角色不直接调用；仅供理解下游消费方式）',
    reason: '让 writer 知道自己的输出会被怎样消费，从而不写出 workflow 层的东西',
  },
];
```

```ts
// src/packs/anima/agents/writer/grants.ts —— 角色专用
export const WRITER_TOOL_GRANTS: readonly ToolGrant[] = [
  {
    tool: 'catalog_search' as ToolName,
    scope: 'role',
    declaredBy: 'anima/writer',
    onlyRoles: ['writer' as RoleId],
    reason: 'writer 是本流程唯一需要逐 tag 验证词表存在性的角色；auditor 只审不查',
  },
];

export const WRITER_SKILL_GRANTS: readonly SkillGrant[] = [
  {
    kind: 'pack-skill',
    ref: 'agents/writer/skill/tag-order.md',   // ← 含角色段 writer（I2）
    scope: 'role',
    declaredBy: 'anima/writer',
    inject: 'always',
    reason: '标签的排列顺序是 writer 的核心产出约束，摘要无法替代全文（必须 always）',
  },
  {
    kind: 'pack-skill',
    ref: 'agents/writer/skill/char-budget.md',
    scope: 'role',
    declaredBy: 'anima/writer',
    inject: 'always',
    reason: '1200 字符上限在 20–40 tag 之间如何分配，需要具体数字表，摘要不够',
  },
];

/** 显式拒绝：writer 绝不能调 prompt_author（自指回路） */
export const WRITER_DENY_TOOLS: readonly ToolName[] = [
  'prompt_author' as ToolName,
];
```

### 5.2 h3 writer

```ts
// src/packs/h3/agents/writer/index.ts
export const writerRole: AgentRole = {
  id: 'writer' as RoleId,
  name: 'h3 shot writer',
  persona: h3WriterPersona,      // 逐镜自然语言分镜：镜号/景别/运镜/动作/微表情/声音
  rules: h3WriterRules,          // 4–15s 时长、跨镜连续性
  outputSchema: { $ref: 'h3/shot-output' },
  blocks: (ctx) => [/* 镜号表、时长预算、参考图约束 */],
  tools: [...H3_PACK_TOOL_GRANTS, ...H3_WRITER_TOOL_GRANTS],
  skills: [...H3_PACK_SKILL_GRANTS, ...H3_WRITER_SKILL_GRANTS],
};
```

```ts
// src/packs/h3/agents/_shared/grants.ts —— 与 anima 的 pack 级完全不同
export const H3_PACK_TOOL_GRANTS: readonly ToolGrant[] = [
  {
    tool: 'minimax_scenario' as ToolName,
    scope: 'pack',
    declaredBy: 'h3',
    reason: 'h3 角色需要查官方场景模板来对齐字段结构（该工具自带 rating gate）',
  },
];

export const H3_PACK_SKILL_GRANTS: readonly SkillGrant[] = [
  {
    kind: 'pack-skill',
    ref: 'shot-grammar.md',            // → assets/packs/h3/skills/shot-grammar.md
    scope: 'pack',
    declaredBy: 'h3',
    inject: 'lazy',
    summary: 'H3 分镜语法：镜号 / 景别 / 运镜 / 动作 / 微表情 / 声音 六要素的书写约定',
    reason: 'writer 与 continuity-auditor 必须用同一套语法，否则审计无法逐项对齐',
  },
  {
    kind: 'pack-skill',
    ref: 'continuity-rules.md',
    scope: 'pack',
    declaredBy: 'h3',
    inject: 'lazy',
    summary: '跨镜连续性：人物外观、服装、道具、光源方向、时间推进的一致性约束',
    reason: 'writer 要在写时就避免断裂，auditor 要用同一份规则判定，规则必须同源',
  },
];

export const H3_WRITER_TOOL_GRANTS: readonly ToolGrant[] = [
  // 注意：h3 writer 没有 catalog_search —— anima 词表对 h3 无意义
  // （model-pack-architecture.md:363-364 的原话：「anima writer 可查 catalog，h3 writer 不需要」）
];
```

**关键差异（跨 pack，无任何共享）**：

| | anima writer | h3 writer |
|---|---|---|
| 工具 | `catalog_search` | `minimax_scenario` |
| pack skill | `tag-weights.md`, `camera-image` | `shot-grammar.md`, `continuity-rules.md` |
| 角色 skill | `tag-order.md`, `char-budget.md` | `agents/writer/skill/shot-timing.md`, `agents/writer/skill/sound-cue.md` |
| 输出形态 | 20–40 个 tag，≤1200 字符 | 逐镜自然语言，4–15s |

**两者没有任何一行可共享**——这正是 `model-pack-architecture.md:398` 的结论，也是"pack 之间禁止横向依赖"（`:99-113` 硬约束 B）的直接后果。**如果 h3 writer 想要 anima 的某个 skill，唯一合法路径是把它上移到 `kernel/` 或 `assets/shared/`，而不是 import `packs/anima/`。**

### 5.3 anima auditor

```ts
// src/packs/anima/agents/auditor/index.ts
export const auditorRole: AgentRole = {
  id: 'auditor' as RoleId,
  name: 'anima auditor',
  persona: auditorPersona,       // 只判定、不重写
  rules: auditorRules,
  outputSchema: { $ref: 'anima/audit-output' },
  blocks: (ctx) => [/* 待审文本、rubric */],
  tools: [
    ...PACK_TOOL_GRANTS,         // ← 与 writer 相同（catalog_search）
  ],
  skills: [
    ...PACK_SKILL_GRANTS,        // ← 与 writer 相同（tag-weights, camera-image）
    ...AUDITOR_SKILL_GRANTS,     // ← 与 writer 不同
  ],
};

export const AUDITOR_SKILL_GRANTS: readonly SkillGrant[] = [
  {
    kind: 'pack-skill',
    ref: 'agents/auditor/skill/audit-checklist.md',
    scope: 'role',
    declaredBy: 'anima/auditor',
    inject: 'always',
    reason: '逐项判定表必须完整注入，摘要会导致漏检项',
  },
];

/**
 * ★ auditor 与 writer 的关键差异：共享"查什么"，但不共享"怎么写"。
 *   - 共享：catalog_search（pack 级）、tag-weights.md（pack 级）
 *   - 专用：auditor 有 audit-checklist.md，writer 有 tag-order.md / char-budget.md
 *
 * 这是本设计要证明的事：共享与专用可以在同一个 pack 内干净分开，
 * 且"分开"体现在目录结构上（_shared/ vs <role>/skill/），不只是类型字段。
 */
```

**auditor 不继承 writer 的 skill**：`agents/writer/skill/tag-order.md` 的 `declaredBy` 是 `anima/writer`，`resolveRoleGrants` 在步骤 4 只接受 `declaredBy === 'anima/auditor'` 的 role 级声明，**所以 writer 的专用 skill 在 auditor 的 `RoleGrants.skills` 里根本不出现**。这就是 §7 要测的"角色 A 拿不到角色 B 的专用 skill"。

---

## 6. 迁移影响与实施顺序

### 6.1 14 个工具的重新归位

| 工具 | 现在 | 迁往 | 变更类型 | 风险 |
|---|---|---|---|---|
| `prompt_author` | `src/tools/` | 不动（L0） | 无 | 需在 grant 里被所有角色 deny |
| `prompt_compile` | `src/tools/` | 不动（L0） | 无 | — |
| `prompt_audit` | `src/tools/` | 不动（L0） | 无 | — |
| `prompt_expand` | `src/tools/` | 不动（L0） | 无 | — |
| `prompt_reverse` | `src/tools/` | 不动（L0） | 无 | — |
| `prompt_feedback` | `src/tools/` | 不动（L0） | 无 | — |
| `profile_list` | `src/tools/` | 不动（L0） | 无 | — |
| `style_save` | `src/tools/` | 不动（L0） | 无 | 写共享资产，必须 L0 |
| `style_list` | `src/tools/` | **拆**：`applies_to` 分流 | 中 | 需先确认 `sd` 项归属（暂留 kernel） |
| `catalog_search` | `src/tools/` | `packs/anima/tools/` | 中 | 注册点从 `plugin/index.ts:85-98` 改到 pack |
| `catalog_artist_add` | `src/tools/` | `packs/anima/tools/` | 中 | 写操作，需 deny 给所有角色 |
| `catalog_build` | `src/tools/` | `packs/anima/tools/` | 中 | 运维级，需 deny 给所有角色 |
| `catalog_relations` | `src/tools/` | `packs/anima/tools/` | 中 | 同上 |
| `minimax_scenario` | `src/tools/` | `packs/h3/tools/` | 中 | 带 rating gate，迁移时勿改行为 |

**迁移动机**：`catalog_*` 只对 anima 有意义，`minimax_scenario` 只对 h3 有意义。留在 `src/tools/` 会让 kernel 间接依赖模型概念——违反硬约束 A（`model-pack-architecture.md:99-113`）。**但迁移不改变注册层**：工具仍注册在 preset 层（否则 §4.4 执行点 3 的祖先陷阱会反转），只是**代码位置**下沉。

> 这条很重要：**代码位置（pack）与注册层（preset）是两个独立维度**。pack 化是代码组织，注册层是 DSH scope。混为一谈会导致"迁到 pack 后发现 restrict 失效"。

### 6.2 实施顺序（5 个阶段，每阶段可独立验收）

| 阶段 | 内容 | 验收 | 回滚 |
|---|---|---|---|
| **P0 类型与解析器** | `kernel/grants/{types,resolve}.ts` + 单测 | `resolveRoleGrants` 的 12 个纯函数用例全绿 | 删目录即可（无调用方） |
| **P1 校验器** | `kernel/grants/validate.ts` + 把现有 pack 的 grant 声明补齐 | 坏声明能被拒；`validateGrants` 在 pack 加载路径上被调用 | 校验可临时降级为 warn（env 开关） |
| **P2 角色目录化** | `agents/*.ts` 平铺文件 → `agents/<role>/` 目录 | I1/I2/I3 不变式测试全绿；14 个工具归位 | git revert 单个 pack |
| **P3 prompt 级隔离** | `enforce.ts` 的 `buildRolePrompt`；skill-B 注入 | 角色 A 的 prompt 里搜不到角色 B 的 skill 文本 | 开关 `PM_ROLE_SKILLS=off` 回退到"无 skill 注入" |
| **P4 工具级拒绝** | `installRoleToolGuard` + `engine.ts` 登记点 | 角色调未授权工具被拒且出 advisory | 开关 `PM_ROLE_TOOL_GUARD=off` |
| **P5 skill-A 缺口披露** | advisory `dsh_skill_scope_unsupported` | 文档 + advisory 一致 | 无需回滚 |

**关键路径**：P0 → P1 → P2 是串行（每步依赖上一步）。P3 与 P4 可并行（不同执行点）。P5 独立。

**为什么 P2（目录化）在 P3/P4 之前**：目录化是**纯重构**，无行为变化，可以独立验证。先做它，后续 P3/P4 才能在稳定的路径上写测试。反过来（先做隔离再改目录）会让每个测试都得同时适配路径与行为。

### 6.3 对现有测试的影响

- `tests/pe-framework/workflow/guard.test.ts`：**不改**（断环逻辑保留，与 grant 是两道独立防线）。
- `tests/pe-framework/llm/subagent-tool-runner.test.ts`：**建议删除**——它测的 `PIPELINE_TOOL_ALLOW` 是孤儿代码（§1.2 路径 A），保留会误导后来者以为工具白名单已经工作。
- `tests/tools/h3-gate-error.test.ts`：**不改**（文案逐字节钉死）。
- 新增 `tests/kernel/grants/**`：见 §7。

### 6.4 需要同步修订的文档

1. `docs/specs/2026-11-25-model-pack-architecture.md`：
   - `:346-365` 补 `ToolGrant` / `SkillGrant` 定义（引用本文 §4.1）。
   - **`:809` 改写**：把「不把 AGENTS.md / skills 当运行时调度机制」明确为「不把 **DSH 注册的 SKILL.md**（skill-A）当运行时调度机制」，并加一句「pack 自有的角色技能片段（skill-B）是 pack 资产，受 grant 约束」。
2. `AGENTS.md`：§4「不要做的事」增加一条——「不要在 `packs/<id>/agents/_shared/` 之外写角色共享内容；共享物不得出现角色目录段」。

---

## 7. 可测试性方案

### 7.1 测试分层

| 层 | 目录 | 数量 | 速度 | 依赖 |
|---|---|---|---|---|
| 纯函数单测 | `tests/kernel/grants/resolve.test.ts` | ~20 | 毫秒 | 无 |
| 不变式测试 | `tests/kernel/grants/invariants.test.ts` | ~12 | 毫秒（读文件系统） | 真实 pack 目录 |
| 校验器测试 | `tests/kernel/grants/validate.test.ts` | ~14 | 毫秒 | 内存 fake |
| 集成（prompt） | `tests/packs/role-skills.test.ts` | ~6 | 秒 | 真实 pack + fake LLM |
| 集成（guard） | `tests/kernel/grants/guard.test.ts` | ~5 | 秒 | fake ctx.tools |
| 回归（不可越权） | `tests/packs/cross-role.test.ts` | ~8 | 秒 | 全部 pack |

### 7.2 核心用例：**"角色 A 拿不到角色 B 的专用工具 / skill"**

这是本设计最需要证明的一条。分四个层次测，**每一层都能独立失败**——这样故障定位不会含糊。

#### 用例组 1：解析层（最快，最先失败）

```ts
describe('resolveRoleGrants — 跨角色隔离', () => {
  it('anima auditor 的 tools 集合不含 writer 的 role 级专用工具', () => {
    const writer  = resolveRoleGrants({ pack: 'anima', role: 'writer',  ...fixtures });
    const auditor = resolveRoleGrants({ pack: 'anima', role: 'auditor', ...fixtures });

    const writerOnly = difference(writer.tools, auditor.tools);
    expect(writerOnly.size).toBeGreaterThan(0);          // 先证明确有差异，否则测试无意义
    expect(auditor.tools).not.toContain('writer_only_tool');
  });

  it('anima auditor 的 skills 不含 writer 的 tag-order.md', () => {
    const auditor = resolveRoleGrants({ pack: 'anima', role: 'auditor', ...fixtures });
    const refs = auditor.skills.map(s => s.ref);
    expect(refs).not.toContain('agents/writer/skill/tag-order.md');
    expect(refs).not.toContain('agents/writer/skill/char-budget.md');
  });

  it('anima writer 与 auditor 共享的 pack 级 skill 完全相同', () => {
    const writer  = resolveRoleGrants({ pack: 'anima', role: 'writer',  ...fixtures });
    const auditor = resolveRoleGrants({ pack: 'anima', role: 'auditor', ...fixtures });
    const packSkills = (g) => g.skills.filter(s => s.ref.startsWith('assets/') || !s.ref.includes('/skill/'));
    expect(packSkills(writer)).toEqual(packSkills(auditor));   // 共享部分必须一致
  });

  it('h3 writer 的 grant 与 anima writer 无交集（跨 pack 零共享）', () => {
    const a = resolveRoleGrants({ pack: 'anima', role: 'writer', ...animaFixtures });
    const h = resolveRoleGrants({ pack: 'h3',    role: 'writer', ...h3Fixtures });
    expect(intersection(a.tools, h.tools).size).toBe(0);
    expect(intersection(refs(a.skills), refs(h.skills)).size).toBe(0);
  });

  it('deny 优先于 global allow（prompt_author 对所有角色不可用）', () => {
    for (const role of ['writer', 'auditor', 'repairer', 'enrich']) {
      const g = resolveRoleGrants({ pack: 'anima', role, ...fixtures });
      expect(g.tools).not.toContain('prompt_author');
      expect(g.trace.some(t => t.name === 'prompt_author' && t.action === 'deny')).toBe(true);
    }
  });
});
```

#### 用例组 2：目录不变式（I1 / I2 / I3）

```ts
describe('目录分层不变式', () => {
  it('I1：所有 scope=global|pack 的 skill 路径不含任何 RoleId 段', async () => {
    const roleIds = await collectRoleIds();          // 扫描 agents/*/ 目录名（跳过 _ 前缀）
    for (const pack of await collectPacks()) {
      for (const g of pack.grants.skills.filter(s => s.scope !== 'role')) {
        const segments = g.ref.split('/');
        for (const role of roleIds) {
          expect(segments).not.toContain(role);      // 共享物里出现角色段 = 违规
        }
      }
    }
  });

  it('I2：所有 scope=role 的 skill 路径含且仅含其声明角色段', () => {
    for (const g of allRoleSkills()) {
      const declaredRole = g.declaredBy!.split('/')[1];
      const segments = g.ref.split('/');
      expect(segments).toContain(declaredRole);
      // 且不包含其他角色段
      for (const other of roleIds.filter(r => r !== declaredRole)) {
        expect(segments).not.toContain(other);
      }
    }
  });

  it('I3：_ 前缀目录永不被解析为 RoleId', async () => {
    const ids = await collectRoleIds();
    expect(ids).not.toContain('_shared');
    expect(ids).not.toContain('_template');
  });

  it('每个角色目录都有 grants.ts，且 _shared 目录不含 index.ts', async () => {
    for (const pack of await collectPacks()) {
      const dirs = await readdir(`src/packs/${pack}/agents`);
      for (const d of dirs.filter(x => !x.startsWith('_'))) {
        expect(await exists(`src/packs/${pack}/agents/${d}/grants.ts`)).toBe(true);
      }
      expect(await exists(`src/packs/${pack}/agents/_shared/index.ts`)).toBe(false);
    }
  });
});
```

> 为什么不变式测试要扫**真实文件系统**而不是 fixture：I1/I2 的价值在于**防止新增代码时破例**。用 fixture 测等于只测了解析器，测不到"有人把文件放错地方"。

#### 用例组 3：校验器（fail-fast）

```ts
describe('validateGrants — 失败语义', () => {
  it('未知工具名 → 抛 unknown_tool_grant，且错误里列出已知名', () => {
    expect(() => validateGrants({ ...f, registeredTools: new Set(['catalog_search']) }))
      .toThrowError(/unknown_tool_grant/);
    expect(caught.message).toContain('catalog_search');   // 帮助定位
  });

  it('角色 grant 引用 packs/other/ 路径 → 抛 cross_pack_reference', () => {
    const bad = { ...f, roleDecl: { skills: [{ ref: 'packs/h3/skills/shot-grammar.md', ... }] } };
    expect(() => validateGrants(bad)).toThrowError(/cross_pack_reference/);
  });

  it('scope=role 的 skill 放在 _shared/ 下 → 抛 role_tool_outside_role_dir', () => {
    const bad = { ...f, roleDecl: { skills: [{ ref: 'agents/_shared/skill/x.md', scope: 'role', ... }] } };
    expect(() => validateGrants(bad)).toThrowError(/role_tool_outside_role_dir/);
  });

  it('skill 文件缺失 → 抛 missing_skill_file', () => { /* ... */ });
  it('reason 为空 → 抛 missing_grant_reason', () => { /* ... */ });
  it('单角色 always 注入超 4KB → 抛 skill_budget_exceeded', () => { /* ... */ });
  it('summary 超 200 字符 → 抛 summary_too_long', () => { /* ... */ });

  it('合法声明不抛错（防止校验器过严导致无法启动）', () => {
    expect(() => validateGrants(validFixtures)).not.toThrow();
  });
});
```

#### 用例组 4：运行时（prompt 组装 + 工具拒绝）

```ts
describe('buildRolePrompt — 未授权内容不出现', () => {
  it('auditor 的 system 里搜不到 writer 专用 skill 的任何文本', async () => {
    const writerSkill = await readFile('src/packs/anima/agents/writer/skill/tag-order.md', 'utf8');
    const { system } = buildRolePrompt({ grants: auditorGrants, ... });

    // 用 skill 正文里最独特的一行做哨兵，而不是整个文件（避免格式差异假绿）
    const sentinel = firstMeaningfulLine(writerSkill);
    expect(system).not.toContain(sentinel);
  });

  it('lazy skill 只出现摘要行，不出现正文', () => { /* ... */ });

  it('injectedSkills 与 grants.skills 中 inject=always 的集合一致', () => { /* ... */ });
});

describe('installRoleToolGuard — 模型之外拒绝', () => {
  it('角色调用未授权工具返回 reason，且 reason 里列出可用工具', () => {
    const guard = installRoleToolGuard(fakeCtx);
    registerRole('child-1', 'anima', 'auditor', new Set(['catalog_search']));

    const reason = fakeCtx.tools.evaluateGuard({
      name: 'catalog_build', agent: { id: 'child-1' },
    });
    expect(reason).toMatch(/tool_not_granted/);
    expect(reason).toContain('catalog_search');
  });

  it('角色调用已授权工具放行', () => { /* reason === undefined */ });

  it('顶层调用（无 agent）不受影响', () => {
    expect(fakeCtx.tools.evaluateGuard({ name: 'prompt_author', agent: undefined }))
      .toBeUndefined();
  });

  it('未知 agentId fail-open 并出 advisory（记录已知缺口）', () => {
    const reason = fakeCtx.tools.evaluateGuard({ name: 'catalog_build', agent: { id: 'unknown' } });
    expect(reason).toBeUndefined();
    expect(advisories).toContain('unknown_agent_role');
  });

  it('guard 单调：后注册的 guard 无法把前面的 deny 变回 allow', () => {
    // 直接复用 DSH 语义（index.d.ts:481-489），确保我们的 guard 不试图"豁免"
    expect(fakeCtx.tools.evaluateGuard({ name: 'catalog_build', agent: { id: 'child-1' } }))
      .toMatch(/tool_not_granted/);   // 即使再注册一个返回 undefined 的 guard，结果不变
  });
});
```

### 7.3 一条"防自欺"的元测试

最容易被写坏的测试是**假绿**：比如用 `expect(system).not.toContain('tag-order')`——如果 skill 正文里根本没出现文件名，这条永远通过。所以加一条元测试：

```ts
describe('元测试：隔离断言必须有区分度', () => {
  it('每个 not.toContain 的哨兵，在"应包含"的场景里确实能命中', async () => {
    for (const sentinel of allSentinels()) {
      // 反向验证：writer 自己的 prompt 必须包含它
      const { system } = buildRolePrompt({ grants: writerGrants, ... });
      expect(system).toContain(sentinel);   // ← 若这里失败，说明哨兵选错了，前面的 not.toContain 是假绿
    }
  });
});
```

这条测试的价值：**它让"隔离测试通过"这件事本身变得可信**。没有它，`not.toContain` 可以因为任何原因通过。

### 7.4 CI 门槛

- P0–P2 阶段的测试**必须**在 CI 全绿才能合入（纯函数 + 不变式，无外部依赖）。
- P3–P4 的集成测试需要 fake LLM（`tests/helpers/fake-llm.ts` 已有模式），不进真实网络。
- **禁止**把 `validateGrants` 的失败降级为 warn 后合入——P1 阶段可以临时用 env 开关，但该开关必须有到期日。

---

## 8. 开放问题与需要用户裁决的事项

| # | 问题 | 现状 | 需要谁决定 |
|---|---|---|---|
| 1 | `model-pack-architecture.md:809` 的「skills 不是运行时调度机制」是否按 §3.4 改写？ | 本文给出改写方案 | 用户（规范所有者） |
| 2 | §4.4 执行点 3 的 `roleByChildId` 登记时序（`engine.ts:196-209` 的插入点）是否实测可行？ | **未实测**，本文标注为唯一未验证假设 | 需一次 spike |
| 3 | `style_list` 里 `applies_to: 'sd'` 的预设归属（`packs/sd` 尚不存在） | 暂留 kernel | 用户（排期） |
| 4 | 是否接受"skill-A 无法按角色隔离"作为已知缺口（缺口 G1）？ | 已在 §4.5 披露 | 用户（可接受性） |
| 5 | 角色专用**工具**目前为零（14 个里没有"只给某角色"的）。§4 的类型支持它，但**没有真实用例**——是否先只实现 pack 级 + deny，把 role 级 tool 留到有真实需求时再落地？ | 建议：先留类型，不造空目录 | 用户 |

> 关于第 5 点：**不要为了对称而造空目录**。角色专用 *skill* 有真实需求（anima writer 的 tag-order 确实只有 writer 需要），角色专用 *tool* 目前没有。设计支持它，但不应该先建 `agents/<role>/tools/` 的空壳——那会让 I2 的测试变成"测一个不存在的场景"。

---

## 附录 A：来源清单

**代码（本仓库）**

- `plugins/prompt-forge/src/pe-framework/llm/transport.ts:129-138, 155-165`
- `plugins/prompt-forge/src/pe-framework/llm/subagent-v2.ts:9-15, 38-52, 54-66, 98, 118`
- `plugins/prompt-forge/src/pe-framework/llm/subagent-tool-runner.ts:20, 30, 52, 56`（孤儿）
- `plugins/prompt-forge/src/pe-framework/llm/subagent-text.ts:56`（孤儿）
- `plugins/prompt-forge/src/pe-framework/workflow/types.ts:22, 27-38`
- `plugins/prompt-forge/src/pe-framework/workflow/engine.ts:1-12, 49, 55-58, 67, 99-109, 115-185, 196-209`
- `plugins/prompt-forge/src/pe-framework/workflow/guard.ts:5-9, 11-21, 23-30, 37-46, 62-69`
- `plugins/prompt-forge/src/tools/prompt-author.ts:1084-1092, 1093, 1221-1227, 1230-1235, 1236-1240, 1296-1300, 1516, 1529-1537, 2013`
- `plugins/prompt-forge/src/tools/catalog-search.ts`（工具形状）
- `plugins/prompt-forge/src/plugin/index.ts:38, 85-98`
- `plugins/prompt-forge/docs/specs/2026-11-25-model-pack-architecture.md:15, 34, 99-113, 115-124, 130-209, 211-228, 273-298, 322-341, 346-365, 368-398, 400-421, 796-801, 809`
- `plugins/prompt-forge/node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts:471-489, 540-578, 602-609, 611, 622, 625-648, 650-656`
- `plugins/prompt-forge/node_modules/@deepseek-ai/dsh-tools/lib/index.js:2779-2796, 2811-2820`
- `plugins/prompt-forge/node_modules/@deepseek-ai/dsh-agent/lib/types/index.d.ts:32-36, 100-114`
- `plugins/prompt-forge/node_modules/@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts:60-72`
- `temp/audit/skill-index.ts:19-20, 39, 115-122, 173, 349-360, 473, 484, 503`
- `temp/audit/dsh-subagent-types.ts:30-67, 129-137, 142-153`
- `temp/audit/dsh-subagent-index.ts:253-275, 582`
- `loader.js:232-284, 286-320, 405, 644`
- `agent.cordis.yml`, `preset.yml`, `AGENTS.md`

**外部资料**

- SixDegree, "We Gave LLMs 150 Tools: Here's What Broke." (2026-03-22) — <https://sixdegree.ai/blog/mcp-tool-overload>
- Repantis et al., "How Many Tools Should an LLM Agent See? A Chance-Corrected Answer", arXiv:2605.24660 — <https://arxiv.org/html/2605.24660v2>
- Gillespie & Perry, "Scaling Enterprise Agent Routing: Degradation, Diagnosis, and Recovery", arXiv:2606.17519 — <https://arxiv.org/abs/2606.17519>
- Song & Wei, "More Skills, Worse Agents? Skill Shadowing Degrades Performance When Expanding Skill Libraries", arXiv:2605.24050 — <https://arxiv.org/abs/2605.24050>
- Babu & Iyer, "ToolChoiceConfusion: Causal Minimal Tool Filtering for Reliable LLM Agents", arXiv:2606.06284 — <https://arxiv.org/abs/2606.06284>
- OWASP, "MCP Security Cheat Sheet" — <https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html>
- Anthropic, "Equipping agents with Agent Skills" — <https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills>
- Anthropic, `skills/claude-api/shared/agent-design.md` — <https://raw.githubusercontent.com/anthropics/skills/main/skills/claude-api/shared/agent-design.md>

**未找到权威资料、本文为推导的部分**

- 四层作用域的具体层数（Anthropic 的三层是 skill *内部*披露层级，不是作用域层级）
- `ToolGrant` / `SkillGrant` 的具体字段与失败语义
- I1 / I2 / I3 三条目录不变式
- "角色专用 skill 放 `agents/<role>/skill/`" 的具体形状
- token 预算的具体数值（4 KB / 6 KB / 8 个 / 200 字符）——依据 §2.1 的量级推算，非直接引用
