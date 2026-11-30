# 角色设计定稿裁定（2026-11-25）

> 本文记录 Model Pack 架构从「调研」进入「实现」前，对四路调研与 `_section-15-roles.md` 之间三处分歧的最终裁定。
> 裁定是权威的：实现按本文执行，不再逐处请示。依据的四份调研见 `docs/research/2026-11-25-*.md`。

## 背景：为什么需要裁定

四路调研（anima 角色 / h3 角色 / skills 架构 / 跨模型差异）基于**当前真实代码**，得到的是「现状 5 角色 + 逐字 persona + 真实预算」。
`_section-15-roles.md` 是一份更早的**目标设计**，提出「7 角色（含新增 lexicon / reference-planner / approver / look-doctor）+ 8 项现存缺陷修复 D1–D11」。

两者不是对错关系，而是**基线 vs 目标**关系。若不划分清楚，P0「纯搬移零行为变更」与「重新设计角色」会互相打架。

## 裁定一：命名与角色集——基线 5 角色进 P0，新增角色进 P3+

**现状（真实代码，四路调研核实）**

| pack | 真实角色 | 来源 |
|---|---|---|
| anima | `author` / `enrich` / `writer` / `auditor` / `repairer` | M5 蓝图链：`intent/personas.ts` 的 author 产 `SemanticBlueprintV1`；`compositing/{enrich,writer,auditor,repair}.ts` |
| h3 | `script-analyst` / `beat-director` / `writer` / `continuity-auditor` / `repairer` | `directing/{prompts,orchestrate}.ts` |

**目标设计（§15）** 在此基础上新增：`lexicon`（anima，拆 writer 查词职责）、`look-doctor`（anima，可选）、`reference-planner`（h3，修 ReferenceRole 未绑定洞）、`approver`（h3，闸门角色化）。

**裁定**

1. **P0–P2 严格按基线 5 角色搬移**，角色 id 与真实代码一致（`author` 不叫 `intent`，`writer` 不叫 `shot-writer`，`repairer` 不叫 `shot-repairer`）。理由：P0 的验收标准是「174 测试全绿 + 信封逐字段一致」，改名会破坏行为等价性。
2. **§15 保留新增角色作为目标设计**，但每个新增角色标注 `P3+`，并写清它修的现存缺陷（lexicon→D5/D9，reference-planner→D3，approver→闸门角色化）。P3 加第三 pack 验证通过后再逐个引入。
3. **命名对照表写进 §15 开头**，避免实现者把 `intent`（目标）与 `author`（基线）当成两个角色。

**命名对照（权威）**

| §15 目标名 | 基线真实名 | 关系 |
|---|---|---|
| `intent` | `author` | 同一角色，M5 后叫 author；P0 用 author |
| `lexicon` | （无） | P3+ 新增 |
| `enrich` / `writer` / `auditor` / `repairer` | 同名 | 一致 |
| `look-doctor` | （无） | P3+ 可选新增 |
| `script-analyst` / `beat-director` | 同名 | 一致 |
| `reference-planner` | （无） | P3+ 新增 |
| `shot-writer` | `writer` | 同一角色；P0 用 writer |
| `continuity-auditor` | 同名 | 一致 |
| `shot-repairer` | `repairer` | 同一角色；P0 用 repairer |
| `approver` | （无，闸门在编排层） | P3+ 角色化 |

## 裁定二：h3 不使用 catalog_search——改确定性锚点校验

**分歧**：`_section-15-roles.md:122-128,147,186,197` 给 h3 角色授予 `catalog_search`（≤8/≤10/≤15）；`directing/prompts.ts:165/168/237/255/289` 的 persona 也写「有工具 catalog_search 验证风格锚点」。但 `catalog_search` 查的是 **Anima 词表**（`tag-catalog.sqlite` 137 万行），对 h3 的自然语言分镜无意义；主 spec §5.2 `:376` 原注释已写「h3 writer 不需要」。

**裁定**：采纳 skills-architecture 调研 §4.3 建议。

1. h3 全角色**不授予** `catalog_search`；§15 授权矩阵里 h3 的 catalog 授权全部删除。
2. 新增 `packs/h3/agents/_shared/skills/S-h3-anchor-validation.ts`：确定性锚点校验（读取 `packs/h3/knowledge/anchors.json` 的风格锚点索引），替代对 Anima 词表的检索。
3. `directing/prompts.ts` 相关 persona 在 P0 搬移时同步改写口径（「你有 catalog_search」→「锚点由确定性校验注入」），这是**必须的口径修正**，不算行为变更（因为 team seam 本就无工具白名单，该承诺无法强制执行，见 D9）。
4. P0 过渡期若需保留 grant 以维持测试，可保留但在 JSDoc 标 `// P0-compat, remove after anchor-validation lands`；P1 必须有 `S-h3-anchor-validation` 单测覆盖后收回。

## 裁定三：§15 并入主 spec + 现存缺陷 D1–D11 的归属

1. 把 `_section-15-roles.md` 全文并入主 spec 作为 §15（放在 §14 之后、附录 A 之前），修正主 spec `:380`、`:980` 的悬空引用。原文保留在 `_section-15-roles.md` 作为独立副本，但主 spec 是权威。
2. §15 开头加「基线 vs 目标」说明 + 上述命名对照表；每个新增角色标 `P3+`。
3. **D1–D11 按 pack 归属分流**，写进各 pack 的 `docs/<id>-defects.md`：
   - 归 anima pack：D1（rating_sensitive 词表形式 + rating_seed 门下沉）、D5（verbatim 位置）、D6（tag 预算统一）、D9（catalog 口径）、D10（lockedOutputLang 字段，entails model-capabilities，留 kernel 但属 DialectCapabilities 混淆，标注）
   - 归 h3 pack：D2（JSON 口径）、D3（ReferenceRole 绑定）、D4（别名归一）、D7（resume hash 阻断）
   - 归 kernel：D8（captain 五槽位）、D11（失败语义对齐）
   - 这些缺陷修复**不属于 P0 纯搬移**，按 pack 归属在 P1–P3 逐项处理；P0 只允许为「保持测试通过」做最小兼容。

## 对实现的影响（一句话）

P0 搬移的是**基线 5 角色 × 2 pack**，不是 §15 的 7 角色目标态；§15 是路线图，不是 P0 的施工图。裁定二使 h3 不依赖 Anima 词表，裁定三使缺陷修复不污染 P0 的零行为变更验收。
