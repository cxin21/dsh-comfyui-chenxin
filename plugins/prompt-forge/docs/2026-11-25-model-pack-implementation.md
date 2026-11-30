# Model Pack 架构实施记录

更新日期：2026-11-28

## 目标与设计裁决

按 `docs/specs/2026-11-25-model-pack-architecture.md` 将模型方言、编排、agents、audit、knowledge、skills 与样式归属到 pack；kernel 保留模型无关的校验、执行、授权、资源解析和 envelope 装配。

原 Appendix C.5 对 `prompt_author` 只做有限路由的历史裁定与本轮用户要求冲突。Appendix C.6 已记录本轮直接要求优先：`prompt_author` 完成通用 preflight 后，对选中 pack 只调用一次 `run(input, deps)`；工具层不保留模型专属生命周期分支，最终 envelope 与反馈写入由公共 shell 负责。各 pack 保持手写、不同的生命周期；不引入通用 pipeline interpreter。

## 实施状态

已完成的代码层工作：

- Pack registry 当前登记 Anima、H3、SD 和 Midjourney。Midjourney 是 prompt-text-only pack，不调用远端服务或图像渲染器；其 pack 文档与注册表一致。
- `ModelPack` / `PackDeps` / `PackOutcome` 已改为面向模型无关的生命周期、角色运行、`authorRecord` 与通用状态/门/追踪。`PackAuthorServices` 提供 intent、stage、critic/evidence、BlueprintV1 持久化/增量分析、enrich、Captain、artifact sink 与 route 等 host 服务。
- `prompt_author` 现为公共调度 shell：按 ready pack 动态解析 target，执行公共安全与授权流程，走 guarded `WorkflowEngine.runRole`，构造公共服务并单次调用 pack `run`，从 `authorRecord.stage` 投影结果并统一写反馈记录。Anima 与 H3 的写作/编排逻辑分别在 pack 内；Midjourney 输出 prompt-text-only StageResult。
- Anima pack 已承接语义意图（含一次可恢复的 schema retry）、legacy slots/BlueprintV1 转换、verbatim 约束、art direction、Captain、pack-local catalog/vector 检索、compositing、受限修复与确定性 fallback，以及 BlueprintV1 best-effort 保存。Anima 五个原角色与 Captain 角色的 grant/skill 已显式接入 `AgentRole.tools/skills`；catalog_search 仅授予 writer/auditor/repairer。repairer 的 catalog fallback 上限为 5。
- H3 pack 承接 script 与 scenario/shots 路径、真实引用资产映射、编译/审核/修复和 engineering artifact 写入。引用提示词遵守官方技能里的 Subject/Picture/Video/Audio 区分；缺少/含糊资产保留为 gap，不造假引用。
- `DialectContract.projectEnvelope` 让 dialect/pack 以通用投影提供额外 envelope 字段。Anima 的跨 target 字段与 variant 检查放在 dialect；工具层不再维护 Anima 专属 compile 分支。
- §8.2 工具路由使用 registry/dialect/knowledge/style 元数据；apply 前验证精确 14 工具集合。Style registry 支持 shared+pack overlays。`profileTargets` 支持 `ModelPack.profileTargets` 显式关联并保留旧格式推断；Midjourney 的 `pe_train_midjourney` 通过 pack metadata 关联到 `mj`，无 Midjourney 专属工具分支。
- 模拟扩展证据：`packs/_template/pack.ts` 是待复制的占位模板，Midjourney 独立实现于 `packs/midjourney/**`，注册表加入 import/数组项，说明见 `docs/packs/midjourney.md`。工具与 kernel 中没有 Midjourney 条件分支；通用 `profileTargets` 基础能力先于该扩展加入，第四 pack 只填元数据。工作树中的 `src/plugin/registry.ts` 当前为未跟踪文件，因此无法用相对提交的 git diff 验证“只改一行”；此处依据源码内容/搜索结果记录，不能宣称已证明一行增量差异。
- 资源解析层支持 pack direct、pack knowledge、shared knowledge 与历史 skills 兼容路径；Anima/H3 声明资源，并有 apply-time ready 检查。
- D1–D11 当前代码落点：D1 Anima rating seeds 下沉到 `packs/anima/audit/policy.ts`，并使用词表形式；D2 H3 director/writer 输出契约统一为裸 JSON；D3 H3 reference planner 仅绑定真实输入并保留 gaps；D4 H3 verdict aliases 归一；D5 writer hard rules、verbatim 与 repair feedback 排在蓝图数据前；D6 编译/写作/回退/机审共用 `ANIMA_TAG_BUDGET`；D7 resume 剧本 hash 不一致为 critical gate；D8 Captain 五槽位及反注入限制；D9 facts.json 确定性注入，catalog_search 最多 5 次兜底；D10 删除未被 family 使用的 `lockedOutputLang`；D11 workflow 分类为 `transport_unavailable`、`llm_failed`、`cancelled`。当前自动化套件覆盖这些更改；此项记录不是独立人工代码审计结论。
- 已写入官方 H3 prompt-writing 指南研究记录：`docs/research/2026-11-28-h3-official-prompt-guidance.md`；Midjourney 扩展说明位于 `docs/packs/midjourney.md`。

## 验证

当前工作树（2026-11-28）运行结果：

| 命令 | 结果 |
|---|---|
| `npm run build` | 通过 |
| `npx tsc --noEmit` | 通过 |
| `npx vitest run --maxWorkers=1 --minWorkers=1` | 186 个测试文件通过；1667 passed、1 skipped |
| `npm run lint` | 退出码 0；0 errors、480 warnings（均为现存 `no-explicit-any` 类警告） |

这些是仓库级静态/自动化验证；它们不证明当前已连接的外部工具宿主加载了这份新 `dist`。

## 真实 author 调用与运行环境限制

已实际调用当前会话提供的 `prompt_author` 工具，而不是测试 fixture：

- Anima（成人植物学家在夜林观察蘑菇，`base`，judge/enrich 关闭）返回：`role_grant_missing: roleToolGuard cannot enforce undeclared role blueprint`。
- H3 只传 `script` 返回：`input 必填`；再同时传 `input` 和 `script` 后返回：`role_grant_missing: roleToolGuard cannot enforce undeclared role enrich`。
- 重新 build 后重试，Anima 仍返回 `... undeclared role blueprint`，H3 仍返回 `... undeclared role enrich`。

这些结果没有产生可比较的真实 prompt，不能声称 Anima/H3 出稿成功。源码检查与直连 provider 测试确认当前 Anima IntentSpec 的 `executionRoleId` 为 `author`，H3 角色表没有 `enrich`，且针对 `blueprint` 的 direct-provider 回归测试通过。只读 Cordis `Config.listConfigs(name='@prompt-forge/dsh-plugin')` 返回 0 个 entry；Cordis `Tool.listTools` 中实际登记的 `prompt_author` 描述仍是旧的固定 target / H3 script 入口 schema，而本工作树工具已改为 ready-pack 动态路由与 scenario/shots 请求。故本轮实际失败与源码、成功的本地测试不一致，能证实当前 Host 未挂载匹配本工作树的 Prompt Forge runtime。此会话未发现安全重载入口，未停止或重启外部宿主，也未通过插件管理器安装/启用插件。成功的真实 Anima/H3 调用仍是未关闭验收项。

## Civitai 对照的证据边界

研究记录 `docs/research/2026-11-28-model-pack-civitai-benchmark.md` 收录可见互动量较高的图片样本：Pony 图像 12097475（17,148 likes / 7,457 hearts，tag/LoRA 元数据）与 Flux 图像 64399178（16,605 likes / 6,085 hearts，自然语言 prompt）。这些是不同图像模型/任务的提示词格式参考；互动量不等于质量证明。未找到可验证为 MiniMax H3 的对应视频样本；HshiKoi 视频样本属于 Illustrious，不能作为 H3 基准。因为当前工具宿主未成功出稿，本轮没有真实输出可与这些样本逐项做文本差距比较。

## 尚未完成的验收

不能将本项目标记为完整验收：当前活动 `prompt_author` 宿主仍对新构建代码返回旧 schema/角色授权错误。待用户/宿主运维方重新加载与该工作树匹配的 Prompt Forge runtime 后，需要：

1. 重新执行真实 `prompt_author` Anima 与 H3 调用，记录生成 ID、envelope 和最终 prompt；H3 场景需按实际输入资产声明 reference-video/reference-audio 关系，不臆造引用。
2. 用 Civitai 图片样本作格式/表达密度对照，明确模型和任务不可直接等价；若无官方 H3 视频样本，继续记为缺口。
3. 将成功运行证据和逐项差距回写本记录；在此之前保持本记录为“代码与自动化验证通过、真实运行验收受宿主集成阻塞”，不得宣称全部完成。
