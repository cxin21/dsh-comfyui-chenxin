# 2026-11-24 Captain 编排设计：船长出计划、代码执行

- **状态**：设计稿（评审中，未实施）
- **范围**：`prompt_author (target=anima)` compositing 管线；h3 directing 见 §8（本次不实施）
- **前序**：`docs/specs/2026-09-17-agentic-pipeline-redesign.md`（A1–A5 / D7 决策全部沿用）；2026-11-24 team-only transport 改造（LLM 调用只走 team seam）

---

## 0. 前提（用户裁定，最高约束）

**插件的根本目标是产出优秀的生图/生视频提示词；LLM 船长是质量杠杆，不是架构装饰。**
由此派生三条硬约束，任何一条不满足即设计无效：

1. **每个船长决策必须映射到一个具体质量机制**。映射不出来的决策不进计划契约（见 §2 反面清单）。
2. **不劣于现状是上线门槛**。captain-on 与 captain-off 必须可对照测量（见 §10），测量不过不上线。
3. **质量底座不可被计划改动**：确定性机器门、D7 fail-open 回退、A4 角色分离、审计每轮必跑（评审开启时）——这些是 09-17 用真实失败换来的病根修复，代码独占，船长无权触碰。

## 1. 形态总览

一次 `prompt_author` 调用内、S1 蓝图完成后、S2 开始前，插入一个船长阶段：

```
S1 意图蓝图(pm-author)
  ↓ 蓝图 observability（form/missing_count/verbatim 约束）
C0 pm-captain：读上下文 → 输出 CaptainPlanV1（白名单 JSON）
  ↓ validateCaptainPlan（非法 → 一次修复重问 → 再非法 → fallbackPlan=现状行为）
S2–S5 按 plan 分派（enrich 深度 / 单双稿 / 修复策略 / 评审投入 / 修复轮数）
  ↓ 控制流（循环、终止条件、门禁、回退）恒为代码
envelope.captain = { source, plan?, reason? }
```

- 船长是**一次 one-shot LLM 调用**（与 intent 同模式：runner + `extractFirstJsonObject` 解析 + 一次修复重试 + fallback 兜底），不是跨回合代理、不是 mailbox 团队。
- 同步契约不变：仍是一次调用出稿 + envelope；新增顶层字段 `captain`（与 `generation_id` 同为"缺省新增 Envelope 字段"模式，老消费者忽略未知顶层键）。
- LLM 调用预算：触发时 3→4 段（§6 成本控制让多数简单请求不触发）；未触发/关闭时零新增。

## 2. 决策空间（白名单，逐项映射质量机制）

### 2.1 计划字段

| 字段 | 白名单取值 | 质量机制映射 | 现状默认 |
|---|---|---|---|
| `enrich.depth` | `'lean' \| 'full'` | 简单题材跳过 S2 省一段延迟；复杂题材保留全扩写（S2 是蓝图质量的主要来源） | `full` |
| `draft.strategy` | `'single' \| 'dual'` | 关键稿双稿并写 + 评审员择优，提升成稿上限（代价：+1 writer + 评审择优） | `single` |
| `repair.strategy` | `'local' \| 'rewrite' \| 'escalate'` | 09-17 验尸根因之一：局部修复救不了结构性问题。`rewrite`=授权**新角色 pm-rewriter**（带门禁违规清单做结构性重写；不是 writer 重入，保持 A4 角色分离）；`escalate`=接受 degraded 收敛 | `local` |
| `repair.maxRounds` | `1 \| 2 \| 3`（代码硬上限 3） | 复杂稿用预算换收敛率；简单稿省轮 | `2`（现 `MAX_CORRECTIONS`） |
| `auditor.mode` | `'off' \| 'fast' \| 'strict'` | 评审投入随稿重要度伸缩；**单调只升不降**（off<fast<strict，见 §3 不变式 1——审计每轮必跑是 09-17 质量底线，船长无权降档） | 用户 `judge_mode` |

### 2.2 反面清单（明确不进契约，代码独占）

- 自由拓扑：改段序、增删角色、跨阶段重排——09-17 病根（审计恒跑/修复≤2/fail-open）就是编排权失控的结果；
- 机器门规则、检索层、D7 回退语义的任何变更；
- 跨回合编排（mailbox / scheduler / 持久团队）——同步契约不变；
- mid-loop 重路由（每轮审计后回问船长）——记入 §11 未来扩展，v1 不做。

## 3. 计划契约

### 3.1 类型（新增 `src/pe-framework/captain/plan.ts`）

```ts
export interface CaptainPlanV1 {
  enrich: { depth: 'lean' | 'full' };
  draft: { strategy: 'single' | 'dual' };
  repair: { strategy: 'local' | 'rewrite' | 'escalate'; maxRounds: 1 | 2 | 3 };
  auditor: { mode: 'off' | 'fast' | 'strict' };
}

export interface ResolvedCaptainPlan {
  plan: CaptainPlanV1 | null;            // null = fallback（行为=现状）
  source: 'llm' | 'fallback';
  reason?: string;                        // captain_disabled / captain_unavailable:<code> / captain_plan_invalid:<msg>
}
```

### 3.2 校验器 `validateCaptainPlan(raw, user)`

- 输入约束：`user.judgeModeExplicit`（用户显式传过 `judge_mode` 时非空）。
- 未知字段 / 非法枚举 / 类型不符 → 拒收并给出逐条 `errors[]`。
- **不变式**：
  1. `plan.auditor.mode` 在质量阶梯（off < fast < strict）上必须 **≥ 用户生效档**：显式声明的 `off`/`strict` 锁死；`fast` 或未声明（默认 `fast`）时可升至 `strict`，任何情况不得降档——审计每轮必跑是 09-17 病根修复，船长无权削弱；
  2. `draft.strategy === 'dual'` 要求 `plan.auditor.mode !== 'off'`——没有评审员的择优是掷硬币；
  3. `repair.maxRounds ≤ 3`（校验层与执行层双重硬上限）。
- 输出解析统一走 `extractFirstJsonObject`（`src/pe-framework/llm/json-extract.ts` 现有缝）。

### 3.3 解析与兜底 `resolveCaptainPlan(...)`（新增 `src/pe-framework/captain/resolve.ts`）

与 intent 蓝图同模式的失败语义：

```
captainRunner 缺失/抛错   → ResolvedCaptainPlan{plan:null, source:'fallback', reason:'captain_unavailable:<code>'}
输出解析失败 → 一次带错误信息重问 → 再失败 → fallback（reason:'captain_plan_invalid:<msg>'）
校验拒收     → 同上（一次修复重问机会）
```

`fallbackPlan()` = `{enrich:'full', draft:'single', repair:{strategy:'local', maxRounds:2}, auditor:{mode:用户档}}`，即**逐字段等于现状行为**。

## 4. 接线（唯一工具层改动点：`prompt-author.ts` compositing 分支，L1489–1530 区域）

1. S1 蓝图完成后组装 `CaptainContext`：`input`（截断）、`resolved.rating`、`judgeMode` 及是否显式声明、`variant`、蓝图 observability（`draft.missing`、form、verbatim 约束摘要）、`style_id` 预设 hints。
2. `captainRunner = roleRunner('captain', 'pm-captain')`（编排决策不是评审——`judge_mode==='off'` 时**仍然启用**，除非 `captain:'off'` 或未触发 §6 条件）。teammate 名 `pm-captain` 满足 `[a-z0-9-]{2,32}` 非 lead 归一化。
3. `resolvedPlan = await resolveCaptainPlan(ctx, captainRunner)`；随后 deps 组装按 plan 分派：
   - `enrich.depth==='lean'` → 跳过 S2（trace 记 `semantic_enrich: skipped`）；
   - `draft.strategy==='dual'` → 并发两次 writer（`Promise.all`），机器门各自过筛后交 auditor 择优（M3，见 §9）；
   - `repair.strategy==='rewrite'` → 注入 `rewriterRunner`（M2）；
   - `orchestrateCompositing(..., { maxCorrections: plan.repair.maxRounds, plan })`。
4. **envelope 顶层新增**：
   ```json
   "captain": { "source": "llm", "plan": { "enrich": {...}, "draft": {...}, "repair": {...}, "auditor": {...} } }
   ```
   fallback 时 `plan` 省略、`reason` 必填。
5. **trace**：新增 `captain` 节点（ms、plan 摘要、fallback 原因），随现有文件 trace 落盘（供离线 A/B 检索）。
6. **`recordGenerationSafe`** 增记 plan 摘要与 source——与 `prompt_feedback` 的 `generation_id` 可 join，A/B 测量靠它。

## 5. 船长 persona（prompt 注入）

- **输入**（文本，无工具）：意图原文（截断 ≤ 600 字）、rating、`judge_mode` 及声明状态、蓝图 observability、风格预设 hints、用户显式编排要求（若有）。
- **决策准则表**（§2.1 表格指令化写进 prompt）：何时值得双稿（explicit rating / 复杂构图 / 用户点名质量）、何时 lean（蓝图 missing=0 且意图简单）、何时 rewrite（历史 loop_exhausted 特征：结构性违规而非局部措辞）。
- **输出契约**：单个 JSON（CaptainPlanV1），无解释文本（`extractFirstJsonObject` 容忍 fence 兜底）。
- **强制语句**：值必须在白名单内；不确定时选保守默认（=现状）；禁止发明字段。

## 6. 触发与成本

新增参数 `captain?: 'auto' | 'on' | 'off'`（缺省 `auto`）。

- `off`：完全不调船长（plan=fallback，reason=`captain_disabled`）。
- `on`：无条件调。
- `auto`（默认）：满足任一才调——
  `input` 长度 ≥ 120 字符 ‖ `rating !== 'safe'` ‖ `judge_mode === 'strict'` ‖ 蓝图 `missing_count > 0` ‖ 用户显式编排诉求命中。
- 成本核算：auto 未触发 → 3 段（零新增）；触发 → 4 段；`dual` 启用 → +1 writer（M3）。

## 7. 失败语义（D7 沿用，逐条复述）

- 船长三类失败（transport_unavailable / llm_failed / parse_failed）→ advisory + fallbackPlan，**永不阻塞出稿**；
- 计划只影响"派谁、派几次、投入多少"，不影响任何终止条件、门禁阈值、回退路径；
- auditor 故障降级、writer/repair 耗尽回退 `deterministicCompose`——与 2026-09-17 spec §D7 完全一致，本次零改动。

## 8. h3 方向（后续独立设计稿，本次不实施）

h3 directing（`src/pe-framework/directing/orchestrate.ts` 五槽位）结构不同：单镜独立成文、两段式用户授权（`await_user_approval`）。船长可接入的对应位：S2 授权挂起前的计划（逐镜并行度、修复预算、审核深度），契约与校验器可复用（§3 同一 `CaptainPlanV1` 的 h3 投影）。**需要独立设计稿评审，不在本次范围**——用户前提含生视频，此节保证路径存在但按方言分期。

## 9. 分期实施（评审通过后）

| 期 | 内容 | 新增机制 | 风险 |
|---|---|---|---|
| M1 | `captain/plan.ts` + `captain/resolve.ts` + persona + `orchestrate.ts` 消费 `enrich.depth`/`repair.maxRounds`/`auditor.mode` + prompt-author 接线 + envelope/trace | 纯编排开关（不新增角色/调用形态） | 低 |
| M2 | `repair.strategy==='rewrite'`：新角色 pm-rewriter（persona=带违规清单的结构性重写；A4 分离不破） | 新 LLM 角色 | 中 |
| M3 | `draft.strategy==='dual'`：并写 + 评审择优 | +1 writer / 调用 | 中高（成本） |

每期独立可回滚（plan 校验器保留该字段但执行层降级为默认 + advisory）。

## 10. 验收标准（质量前提的可操作化）

**不劣于现状才上线。**

- 正确性：`npx vitest run`（新增：plan 校验/不变式/回退/触发条件/双稿择优单测；monkey-patch captainRunner 抛错与垃圾 JSON → 行为=现状且 advisory 可见）、`npx tsc --noEmit`、`npm run build`；基线 133 files / 1123 passed 不回退。
- 质量 A/B（上线前一轮真实会话）：同一意图集 ≥10 条（覆盖 image × safe/sensitive × 简单/复杂构图），`captain:'off'` vs `captain:'on'` 各一次：
  1. 机器门 critical 数不增；
  2. `loop_exhausted` 率不升（rewrite 存在的意义是让它下降）；
  3. auditor `needs_revision` 终态比例不升；
  4. `prompt_feedback` 真实打分 ≥5 条/组，`on` 组均分 ≥ `off` 组（允许持平，不允许更差）；
  5. 延迟：p50 增幅 ≤ 1 段 LLM 时间。
- M3 双稿追加验收：择优被采纳稿的 auditor score ≥ 单稿基线。

## 11. 明确不做 / 未来扩展

- 不做：agent-teams 整体替换（结构性冲突：同步契约、无 SDK、无程序化 approve、成本量级——2026-11-24 分析结论）；跨回合团队；机器门/检索层改动。
- 未来扩展（需再评审）：mid-loop 重路由（每轮审计后将 gates+findings 回问船长选下一动作）；anima `blueprint_id` 增量（T1R 缺口）与 captain 计划联动；h3 方言接入（§8）。

---

## 附：决策留痕

- 2026-11-24 用户裁定：要 team 的 LLM 编排 → 形态=船长出 DAG、代码执行 → 交付=先出设计稿。
- 2026-11-24 用户前提："插件能出优秀的生图生视频提示词，这是前提" → 本稿 §0 三条硬约束、§10 可测量验收。
- 沿用不改：2026-09-17 A1–A5、D7；2026-11-24 team-only transport（LLM 调用唯一路径 = `subagents.startActivation`）。
