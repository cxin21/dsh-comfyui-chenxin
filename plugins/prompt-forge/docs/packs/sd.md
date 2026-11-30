# packs/sd — Stable Diffusion 模型包（P3 待归化占位）

## 状态

`status: 'pending'`。**不可出稿**——`run()` 直接抛「sd pack 待归化」。

## 为什么存在

P3 的验收目标是证明「加一个新模型」的改动面收敛：只新增 `src/packs/<id>/**`、
`src/plugin/registry.ts` 的 `PACKS` 一行、`docs/packs/<id>.md`；`kernel/` 与 `tools/` 零改动
（spec §11）。本目录就是这次证明的第三个 pack。

## 为什么不注册 sd 方言

现有契约把 sd 视为「未归化方言」：`getDialect('sd')` 返回 `undefined`，
`prompt_author(target='sd')` 与 `prompt_compile(target='sd')` 返回
`DIALECT_NOT_AVAILABLE` critical gate（`tests/pe-framework/dialect/registry.test.ts`、
`tests/plugin/author-shell.test.ts` 等均断言此行为）。因此本 pack 刻意：

- 不创建 `dialect/sd.ts`，不调用 `registerDialect`；
- `dialect` 保持未初始化造型（同 `_template`）；
- 保留 `status: 'pending'`，`listReadyPacks()` 仍只返回 `['anima', 'h3']`。

## 已落地的 sd 专属内容

- `sdTeam.prompt-writer`：正向 tag 撰写者（质量锚 → 主体 → 细节 → 构图 → 镜头 → 风格；
  权重/BREAK 只在确定语法时用，不臆造 LoRA 触发词）。
- `sdTeam.negative-designer`：分层负向设计者（质量锚 / 伪影 / 解剖 / 内容安全）。
- 两条 persona 均为 sd 场景专用正文，与 anima 的 5 角色、h3 的 5 角色零复用
  （registry.test.ts 新增断言）。

## 归化待办（后续版本）

1. `src/pe-framework/dialect/sd.ts` 实现 `DialectContract`（normalize/compile/audit/targetSlotHint +
   capabilities/constraints/aesthetics），模块级 `registerSdDialect()`。
2. `packs/sd/pack.ts` 的 `run()` 改为转发 sd 最小 pipeline，`status` 置 `'ready'`。
3. 同步解除相关测试里的 `DIALECT_NOT_AVAILABLE` 断言，更新本文件状态。

在此之前不要试图经工具层调用 sd 出稿。
