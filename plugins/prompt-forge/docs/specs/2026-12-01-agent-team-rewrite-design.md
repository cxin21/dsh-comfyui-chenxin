# prompt-forge 改为 AgentTeams 式常驻角色团队 —— 设计文档

日期：2026-12-01
分支：`feat/agent-team-rewrite`
状态：先定死三样（成员拓扑 / 产物契约 / 任务板状态机），未动代码

---

## 0. 结论先行

现在的出稿是「一个进程里的循环」：宿主编排代码按跳依次调 subagent runner，每个节点背后是一个写死的超时常量，**节点有没有做完只能靠回包**，回包没来就重试，重试再没来就整轮判失败。所以一旦某一跳慢了，前面所有跳的成果一起作废——anima 那次 601 秒全是这一跳在顶墙，占比 71%。

改成团队形态要解决的不是「换一个更好的编排框架」，是**把「做完了没」从「回包有没有来」换成「盘上有没有合格的产物」**。产物一旦是盘上的一等公民：

- 成员慢、挂了、超时了，都没关系——去看它该写的那份文件；
- 文件在且校验过，这一跳就算完，下一跳可以开工；
- 文件不在或不合格，这一轮就明确停在那一跳，不往下走，也不假装兜底。

这份文档把三样东西定死：谁是谁（拓扑）、交什么货（产物契约）、怎么推进（状态机）。

---

## 1. 现状实锚（为什么必须动）

### 1.1 那堵墙是默认值，不是物理常数

`plugins/prompt-forge/src/kernel/llm/subagent-provider.ts:50`

```ts
export const DEFAULT_SUBAGENT_TIMEOUT_MS = 300_000;
```

覆盖顺序在 `:73`：`opts.timeoutMs ?? (envTimeout > 0 ? envTimeout : DEFAULT)`。同一个常量还被四处独立引用：`src/kernel/eval/critic.ts:561`（注释记着「60s → 180s → 300s」的三次上调史）、`:565`、`src/kernel/llm/subagent-text.ts:25`、`src/kernel/llm/subagent-tool-runner.ts:28`、`src/kernel/llm/subagent-v2.ts:106`。生产代码里没有第二套兜底。

被时间撑爆的实测：anima 全链 848 秒里 601 秒是 writer 两试各顶满 300 秒全废；h3 历史 `totalMs` 出现过 2 970 039ms（49.5 分钟），是**没有全局预算**时代的记录；而同一份代码在别的时候 103 秒就跑完 krea2。

### 1.2 角色其实早就有，只是没长成成员

现在每个 pack 的角色是一组 persona 常量 + 一段任务拼装函数，跑的时候由编排代码把 role 名字传给 runner。角色清单是真的存在：

| pack | agents 目录里的角色 |
|---|---|
| anima | `captain` `author` `enrich` `writer` `auditor` `repairer`（+ `_shared`） |
| h3 | `script-analyst` `beat-director` `reference-planner` `enrich` `writer` `continuity-auditor` `repairer`（+ `_shared`） |
| krea2 | `writer` |

（`midjourney` 与 `sd` 两个 pack 已在本分支删除，见 §5。）

也就是说**不需要发明角色**，需要的是让每个角色有独立存档的人格与技能、独立的一生（起、干活、交产物、退出），而不是一个被循环调用的函数名。

### 1.3 兜底通道的产出是负资产

有审计门之后，兜底稿必须靠放水才能过门；不放水就是现在这样——兜底稿被 4 个 critical 拦下，`ok=false`，白烧 848 秒。所以新架构里**没有兜底**：拿不到合格产物就是这一轮失败，如实报在哪一跳断的。

---

## 2. 决策一：成员拓扑

### 2.1 通用形态

一次出稿 = 一个团队。

```
宿主协调器（插件代码，确定性，无 LLM）
  ├─ 建任务板 runs/<runId>/board.md，按 pack 拓扑建票
  ├─ 逐跳派单：给角色会话写任务书 → 等产物文件 → 校产物契约 → 推进状态机
  └─ 收口：写 envelope.team，归档 board，销毁全部成员会话

角色会话 × N（ctx.agents.create，各自带人格 + 技能 + 输出契约）
```

四条硬边界：

1. **协调者也是 host**。不 spawn 一个 LLM captain 来做决定——谁先谁后、重不重试、算不算失败，全由插件代码定。anima 现在那个 `captain` agent 保留为**写作侧的角色**（它本来就是写作链的一环），不让它拿到流程权。
2. **不互相派活**。成员之间没有任何消息通道，只有「读上游产物文件、写自己产物文件」。要协商的都有宿主转达。
3. **一次只跑一个出稿**。进程内串行队列，后来的排队。用并发换确定性——这是这次改动的第二目的。
4. **角色常驻，会话不常驻**。角色定义落在磁盘（人格 + 技能 + 契约三段 md），是稳定资产；每个角色每次任务起一个新会话，交完货即 `dispose()`。

第 4 条的理由是硬事实，不是口味：`ctx.agents` 服务面里有 `create / resume / get / list / register / enter / announce`，`SessionStartSource` 枚举里虽有 `'clear'`，但**插件侧没有任何公开的清上下文方法**。复用会话必然把上一轮的任务态带进下一轮，正好撞上「任务态不常驻」。所以「常驻」= 角色定义常驻，不是会话常驻。

### 2.2 每包拓扑（不套模板）

| pack | 成员 | 说明 |
|---|---|---|
| anima | 5：`author` → `enrich` → `writer` → `auditor` →（`repairer`） | 画像五跳；`repairer` 由 rejected 触发，不进主链 |
| h3 | 6：`script-analyst` → `beat-director` → `reference-planner` →（`enrich`）→ `writer` → `continuity-auditor` →（`repairer`） | 分镜链，不是画像链；`enrich` 仅在 brief 显式要求时挂 |
| krea2 | 1：`writer` | 单跳；确定性编译 + 审计由宿主做，失败重派同一角色（round+1） |

链路是**数据依赖**，不是流程规定：哪一跳要读哪一份产物，写在契约里；宿主按 DAG 派单，能并行的（如 h3 的 script-analyst 与 beat-director 都只依赖 brief）就并行派。

### 2.3 会话怎么建（已对过服务面）

```ts
const { agent, dispose } = await ctx.agents.create({
  sessionId,                      // 必填，宿主生成
  meta: { cwd, parentSession, origin: 'subagent', delegationDepth: 1 },
});
await agent.followup(createUserMessage({ content: [{ type: 'text', text: brief }] }));
// 结果不以回包为准，以 runs/<runId>/<hop>.md 落盘为准
```

- 创建没有 timeout 参数，超时由协调器自己拿 `AbortSignal` 管，到点 `agent.cancel()` + `dispose()`。
- 收口不靠 `whenIdle`：以文件系统 watch（或轮询 mtime）为准，会话死不死都能判。
- 失败归属：**宿主判定**。成员的 `status: error` 只是证据，不被采信为判决。

---

## 3. 决策二：产物契约

### 3.1 目录

```
temp/prompt-forge/runs/<runId>/
  board.md          # 任务板（唯一真相）
  brief.md          # 本轮输入（含 input_digest）
  s1-author.md      # 每跳一份，文件名 = <hop>-<role>.md
  s2-enrich.md
  s3-writer.md
  s4-audit.md
  s5-repair-1.md
  result.txt        # 最终可复制成品（宿主从 s3/s5 交付物段抽出）
```

`runId` = `r-<yyyyMMdd-HHmm>-<4位随机>`。目录在派单前建好，成员只写自己那一份文件名（名字写错=没交，视为未完成）。

### 3.2 单份产物 = markdown，front matter 装机器字段

```markdown
---
schema: pf.artifact/v1
run: r-20261201-1530-a1b2
pack: anima
hop: s3
role: writer
round: 1
status: ok                      # ok | partial | error
produced_at: 2026-12-01T15:31:02+08:00
upstream: sha256:9f2c…          # 上一跳「交付物」段 checksum（首跳=brief）
checksum: sha256:4d7e…          # 本文件「交付物」段 checksum
bytes: 1840
---

## 交付物

<tokens…>

## 推导

<为什么这么写；给人和下一跳看，不参与校验>
```

规矩：

- **两段式是硬要求**。`## 交付物` 之下是可直接拿去用的成品（anima/krea2/mj 是提示词原文，h3 是分镜文本，S1 是蓝图 md，S4 是审计结论）。`## 推导` 是自由文本，机器不读。
- **必填字段**：`schema` `run` `hop` `role` `round` `status` `checksum`。缺一即 `rejected`，理由写全。
- `status: error` 时必须另有 `## 失败原因` 段，写清它自己认为卡在哪；不写=契约不完整，同样 rejected。
- `checksum` 只覆盖 `## 交付物` 段，推导随便改都不破坏校验。

### 3.3 checksum 算法（写进实现，别各算各的）

```
取「## 交付物」标题行的下一行起、到下一个二级标题或文件尾为止
→ 行尾 CRLF 归一为 LF
→ 每行去尾部空白
→ 去掉尾部空行
→ UTF-8 编码后 sha256，十六进制小写，前缀 "sha256:"
```

### 3.4 校验器（宿主侧，确定性）

一条链路：

1. 文件存在，可读；
2. front matter 能解析，必填字段齐，`schema`/`run`/`hop`/`role` 与本票一致（防串稿）；
3. `status ∈ {ok, partial, error}`；
4. `checksum` 按 §3.3 复算一致；
5. `## 交付物` 段非空，且长度在 pack 上限内（anima 8192 / h3 32768 / krea2 4096 字符）；
6. pack 专属断言（沿用现有审计规则，不重写）：anima 走 tag 审计门、h3 走切点与引用检查、krea2 走 `validateKreaOptions` + `auditKrea`；
7. 任一条不过 → `rejected`，把失败条目写进 board 的事件流，触发修复轮。

**校验器在宿主，成员不能自评。** 成员可以在 `## 推导` 里写「我自检过了」，那只是话；判决只认 1–6。

### 3.5 envelope 增编排证据

成功与失败都带：

```json
"team": {
  "runId": "r-…",
  "boardPath": "temp/prompt-forge/runs/r-…/board.md",
  "hops": [
    { "hop": "s1", "role": "author", "state": "accepted", "round": 1,
      "ms": 41234, "artifact": "s1-author.md", "checksum": "sha256:…" }
  ],
  "wasteMs": 0
}
```

`wasteMs` = 被判 rejected/parked 的跳累计耗时。这是「走新路」的唯一凭据，也是 waste <5% 的分子来源。

---

## 4. 决策三：任务板状态机

### 4.1 板子自己拥有

宿主 `agentTeams` 服务确实存在（`isEnabled / setEnabled / createTask / getTask / listTasks / updateTask`），但它只有四个状态（`pending | in_progress | completed | deleted`），且绑在 Lead 会话日志上。这套粒度装不下「产物已落盘但还没验」「验过被拒要修」这些真实节点，硬套会把状态塞进 description 变成字符串约定。

所以：**`board.md` 是唯一真相**，状态机自己定；不为记账引入第二个真相源。

`agentTeams` 的形态取它的骨架（覆盖式角色团队、每角色专属技能、任务板）——这是设计取向，不是要复用它的表结构。

### 4.2 状态

| 状态 | 含义 | 谁可以置 |
|---|---|---|
| `pending` | 票已建，未派 | 协调器 |
| `running` | 已派，成员会话在跑 | 协调器 |
| `produced` | 产物已到盘，未验 | 协调器（发现文件出现） |
| `accepted` | 契约校验通过 | 协调器（校验器） |
| `rejected` | 契约校验失败 | 协调器（校验器） |
| `parked` | 到点无合格产物，本轮停在这一跳 | 协调器 |
| `done` / `failed` | 终态 | 协调器 |

### 4.3 转移

```
pending --派单--> running
running --产物合规--> produced --校验通过--> accepted
running --产物不合规/缺字段--> produced --校验失败--> rejected --round<2--> running(round+1)
running --到点且产物不完整--> parked --本轮终止--> failed
accepted --末跳--> done
任意态 --全局预算耗尽--> failed
```

三条守卫：

1. **只有协调器能改板**。成员写不了板（它们只看得到自己那份任务书）。
2. **`parked` 的判据是产物，不是回包**。到点后：文件在且能过 §3.4 前 5 条 → 直接 `accepted`，会话死没死不管；文件不在或残缺 → `parked`。
3. **修复轮上限 2**。`rejected` 触发 `repairer`（该 pack 有的话）或重派原角色；round 到 2 仍 rejected → `failed`，不许再掷。

### 4.4 板面

```markdown
---
schema: pf.board/v1
run: r-20261201-1530-a1b2
pack: anima
state: running        # running | done | failed
started_at: …
budget_ms: 900000
---

| hop | role | ticket | state | round | ms | artifact |
|---|---|---|---|---|---|---|
| s1 | author  | 1 | accepted | 1 | 41234 | s1-author.md |
| s2 | enrich  | 2 | accepted | 1 | 12088 | s2-enrich.md |
| s3 | writer  | 3 | running  | 1 |    —  | s3-writer.md |

## 事件流

- 15:30:02 s1 pending→running
- 15:30:43 s1 produced→accepted（checksum 一致，audit 0 critical）
- 15:31:05 s3 pending→running
```

板子是**每次状态变更整份原子重写**（tmp + rename），不做增量。事件流只追加，是给人看的。

---

## 5. midjourney 与 sd：作用分析与删除决定

### 5.1 midjourney 曾经是什么

一个**只产文本的方言包**，注释原文：「Prompt authoring dialect only. This pack does not submit to or render with Midjourney.」它输出一行带 `--ar 16:9 --seed 7` 的英文提示词，不联系任何 Midjourney 服务、不排队、不出图。

链路四步：`validate brief/options → runAgent('writer') → compileMidjourney → auditMidjourney`。

三种能力分层很清楚：

| 层 | 谁做 |
|---|---|
| 写 prompt 正文（自然语言 + 主体描述） | LLM（预算 1600 tokens，其中 persona 360 / data 700 / rules 220 / 输出 180） |
| 参数尾串拼接（`--ar 16:9 --seed 7 --no …`） | **确定性代码**，逐字符归一空白后按固定顺序拼 |
| 参数合法性 | **确定性代码**（`SUPPORTED_KEYS` 白名单 + 逐项校验） |

关键约束写在 writer 任务书里：「reference only; do not emit flags」——LLM 不许吐参数，参数是代码拼的。

所以它的价值**不在成员编排**，在两件事：一个能把意图写成 MJ 调性的正文作者，一套不信任 LLM 的参数编译器与白名单。

### 5.2 为什么它不该并进五跳

它没有蓝图、没有扩写、没有多轮评审、没有引用素材、没有分镜。硬套 anima 的五跳会有三个后果：三个角色在编不存在的事、每跳多一次 LLM 往返、审计门面对的仍是同一段短文本——纯粹的浪费。

这也正好证伪「迁移=把所有 pack 都改成五跳」这个直觉：**拓扑按 pack 定，五跳只是 anima 的**。这条结论不随删除失效，作为新架构的第一原则保留。

### 5.3 删除决定

用户拍板：只保留 `anima` / `krea2` / `h3` 三个底模，`midjourney` 与 `sd` 两个 pack 整体删除。

依据（可复算）：`data/runtime/feedback.sqlite` 68 条生成记录，target 分布 anima 26 / h3 20 / krea2 22，**midjourney 零条、sd 零条**——从装配进来到删除，这两个 pack 一次都没被真实调用过。

连带删除：

- `src/packs/midjourney/**`（9 文件）与 `src/packs/sd/**`；
- `src/plugin/registry.ts` 的两条 import 与 `PACKS` 数组项；
- `src/resolver/profiles/train/index.ts` 的 `pe_train_midjourney`（`fmt:'sd_tags'`）——它依赖 midjourney pack 的 `profileTargets` 声明，pack 没了会让该 profile 掉进 `sd_tags` 分组、污染 danbooru 列表，故一并移除；
- 测试面：registry / assemble / style-save / profile-list / author-shell 五处断言同步收窄，`sd` 转作「未知 target」的负例。

保留不动（另一条链，与 pack 无关）：

- `src/resolver/taxonomy.ts` 的 `MidJourney: 'sd_tags'` 与 `src/resolver/profiles/reverse/comfyui.ts`：属 `prompt_reverse` 反推路径的内容类型→输出格式映射；
- `src/resolver/profiles/torii/prompts.ts` 的 `### 3. Midjourney-Style Summary:`：torii 扩写 profile 的输出分节，有 parity 测试钉着；
- `src/kernel/types.ts` 的 `TARGETS = ['anima','h3','sd','generic']`：kernel 层方言标识枚举，不是 pack 清单。

代价：那套参数编译器与白名单随包删除，日后要恢复只能从 git 分支取回。这是明确的取舍，不是遗漏。

### 5.4 删除后剩下的三包形态

| pack | 输出形态 | 确定性部分 |
|---|---|---|
| anima | 蓝图 → tag 区 + NL 尾 + negative | tag 审计门 |
| krea2 | 单段英文提示词 | `compileKrea` + `auditKrea` |
| h3 | `[Shot N]` 分镜文本 | 切点校验 + 引用检查 |

三个包都是「LLM 写语义、代码管合法性与预算」的同一结构，差别只在跳数与拓扑。

---

## 6. 迁移范围与落地顺序

范围：`anima` / `krea2` / `h3` 三个包整体替换为团队形态。`midjourney` 与 `sd` 已在本分支删除（见 §5）。

不是「加一个新模式」：旧链**删掉**，新架构就是插件本体。回退靠 git 分支（`main` 不动），不靠运行时开关。

顺序：

1. 内核：协调器 + 产物校验器 + board（三样都是纯函数，先写测试）
2. `krea2` 打通（1 成员 + 重派，最快的闭环）
3. `anima`（5 跳，最重）
4. `h3`（6 跳，带并行支）
5. 删旧链路、清 300s 常量、改 envelope

---

## 7. 验收（四条，与统计无关）

1. `wasteMs / totalMs < 5%`，连续 10 次真跑都满足；
2. envelope 带 `team`（runId / boardPath / hops / wasteMs），能拿 board 复盘每一跳；
3. 旧 300s 常量在**生产代码**里 grep 只剩测试引用；
4. 出稿质量由用户自己生图验，我不做统计对比。

---

## 8. 未定项与风险

- **角色会话的启动开销**。`ctx.agents.create` 每次要建会话，5 跳 = 5 次建会话。若建会话本身要几百毫秒，会比原路径多一次固定成本——第 2 步打通 `krea2` 时就能量出来，量出来再决定要不要预热。
- **h3 的并行支**。`script-analyst` 与 `beat-director` 能否真并行取决于它们是否都只读 brief；若 script-analyst 的产物是 beat-director 的输入，就只能串行。
- **成员的 self-report 不可采信**。这是设计上的选择，代价是：成员如果写了合格文件但内容胡说，机器门查不出来，仍然要靠 `auditor` 角色那一跳。
- **board 原子重写**。并发只有 1，所以重写是安全的；但事件流只追加、整份重写，写坏了没有回滚。
