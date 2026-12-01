# 蓝图纵深 v2 与镜头字段化设计（2026-11-30）

状态：设计 + 实施（本文件先于代码落盘）
作者：阿枢
前置调研：三份外部取证（蓝图结构 / 提示词技能 / 分镜镜头），逐条带来源已在会话内核对

---

## 1. 问题陈述

### 1.1 现状实锚

| 位置 | 现状 |
|---|---|
| `src/kernel/store/blueprint-semantic-schema.ts:16-35` | `core.scene` 四字段全是自由文本（`lighting_idea` 一格里塞光型/光比/色温/方向）；`core.style_hints: string[]` 是唯一风格通道 |
| `src/packs/anima/pack.ts:311` | `const styleText = blueprint.core.style_hints.join(', ')` —— 风格在往返中被压成一串自由文本 |
| `src/packs/anima/dialect/index.ts:1270`、`src/packs/h3/dialect/index.ts:692` | 两处 `style_hints: [], // 风格库 Phase 2` |
| `plugins/prompt-forge/assets/style-presets/` | 82 个风格预设 JSON 已就绪，`src/kernel/styles/registry.ts` 的 `loadStylePresets()` 可加载——**从头到尾没有消费方** |
| `src/packs/anima/audit/policy.ts` | `ANIMA_TAG_BUDGET = {min:20,max:40}`、negative 无分区（`mandatoryNegative` 8 条扁平） |
| `src/packs/h3/dialect/h3-shots.ts` | 已有 `camera/action/micro/carry/ambient/music`（Phase 5 导演级字段）；缺景别、机位、焦段、光线、转场 |

### 1.2 四类真缺口（只列有据的）

1. **风格资产空转**：82 个预设建好、registry 能加载、零消费方。用户每次出稿只能靠 `style_hints` 自由文本，风格不可复用、不可枚举、不可校验。
2. **光照不可表达**：`lighting_idea` 单字符串无法区分「单灯参数」与「布光关系」。glTF `KHR_lights_punctual` 的规范级枚举（type/direction/intensity/color_temp）与摄影侧的 contrast ratio（光比）本属两层，压成一串后两层都丢。
3. **镜头语言不可校验**：h3 shot 的 `camera` 是自由文本，无法机检「运镜是否给了锚定物」「焦段是否与景别矛盾」。调研实证：只写 `camera pans left` 而不给锚定物，模型会自己编物理，结果是背景扭曲 + 视差错乱。
4. **negative 无分区**：anima 的 negative 是一个扁平列表，global/style/subject 三类混在一起，无法按来源给不同上限，也无法让风格预设自带 negative 而不污染主体负例。

### 1.3 不做的事（明确边界）

- 不改 `ANIMA_TAG_ORDER`（人数→主体身份锚→artist→外观/服装→动作→表情→景别/视角→场景锚点→氛围）；调研只证实「分组顺序」这个架构判断对，没有证据支持推翻组内顺序。
- 不改 `mandatoryPositive = ['masterpiece','best quality','score_7']`：`score_7` 是 Pony 六连（score_9..score_4_up）的杂交词，同时出现在我们 base 档与 GUntilB 默认值，大概率是 anima 底模自身约定——**底模 model card 未取到，不擅自改**，只在设计文档挂待确认。
- 不改 `min:20`：官方样本 9–37 说明 20–40 不是行业规范，但下调会改变现有出稿密度与 golden。改为「budget 保持 20–40 硬门，另加 `preferred` 软区间 22–32」——机审只对硬门报警，writer prompt 报软区间。
- 不动 h3 `MAX_PROMPT_CHARS=7000` / 时长 4–15 / 参考数上限等官方信封。
- 不加 mood 枚举（与 `grading_look`、`style.preset_id` 抢同一件事）。
- 不引入 color script 字段（Wikipedia 无此条目，无来源支撑）。
- 摄影蓝图不加 `shot_motion`（属 h3 方言，不进 anima 蓝图）。

---

## 2. 设计

### 2.1 蓝图新增字段（全部 optional，缺省=未指定，语义上「不指定」与「指定为空」不同）

```ts
core.style?: { preset_id?: string; weight?: number; freeform?: string[] }
core.lighting?: {
  key?: { type?: 'directional'|'point'|'spot'|'area'; direction?: LightingDirection;
          quality?: 'hard'|'soft'|'diffused'|'bounced'; color_temp_k?: number; intensity?: number };
  fill?: { ratio?: number; direction?: LightingDirection };
  practicals?: string[];
  atmosphere?: string;
}
core.palette?: {
  dominant?: { name: string; hex?: string }[];   // cap 3
  accent?:   { name: string; hex?: string }[];   // cap 2
  temperature?: 'warm'|'neutral'|'cool';
  grading_look?: GradingLook;
}
core.texture?: { medium?: Medium; grain?: number; contrast?: number; saturation?: number }  // 全部 0–1
composition.camera?: { focal_length_mm?: number; dof?: 'deep'|'medium'|'shallow'; bokeh?: boolean }
composition.anchors?: { subject_id: string; x: number; y: number; w: number; h: number }[]  // 全 0–1
negative?: { global?: string[]; style?: string[]; subject?: string[] }   // cap 6 / 4 / 4
aspect_ratio?: AspectRatio
subjects[].material?: { surface?: string; roughness?: number; metallic?: number }  // 0–1
```

**为什么不合并**：`medium` 是媒介笔触（只能走风格 id 或 tag token），`grain/contrast/saturation` 是成像噪声（可参数化标量），`surface/roughness/metallic` 是物质属性（PBR 标量）。三者混成一个 `material: string` 就是把已经能表达的旋钮重新压平。

**空值纪律**（Character Card V2 先例：`system_prompt: ""` 是显式请求回退，与 `null` 不同）：
- 字段缺省（`undefined`）= 模型没提到，writer 自由发挥；
- 字段给 `null` = 显式请求「不要这一项」（如 `palette: null` 表示不要色板描述）；
- 字符串 `""` 视为未指定。

### 2.2 确定性渲染层（新增 `src/kernel/store/blueprint-depth.ts`）

纯函数，零 LLM，英文输出（蓝图契约是「纯英文画面语义」）：

| 函数 | 输入 | 输出示例 |
|---|---|---|
| `renderLighting(l)` | `core.lighting` | `hard directional key light from upper left at 3200K, soft fill at 1:4 ratio, practical lamps in frame, hazy atmosphere` |
| `renderPalette(p)` | `core.palette` | `dominant muted teal and warm ochre, warm temperature, teal-orange grading` |
| `renderCamera(c)` | `composition.camera` | `85mm lens, shallow depth of field, bokeh` |
| `renderTexture(t)` | `core.texture` | `film medium, grain 0.3, contrast 0.7` |
| `renderStyle(preset, weight)` | 风格预设 + 强度 | 预设 `fragments.image` + 强度档位后缀 |

所有渲染函数：空输入 → 空串（不产生「none」这类噪声词）。

### 2.3 风格预设接线（最高价值、零新增资产）

```
core.style.preset_id ──> loadStylePresets() ──> 命中 preset
   ├─ fragments.image  ──> 追加进 style_hints（在 freeform 之后，保证用户文本优先）
   ├─ negative_hints   ──> 并入 negative.style 分区
   ├─ artist_hints     ──> 受 artist_max 封顶后并入 artist 槽
   └─ art_direction_hints ──> 该字段缺省时作为 lighting/color/composition 的回退值
```

- **未命中 fail-soft**：advisory `style_preset_unknown:<id>`，出稿继续（不阻断）。
- **强度**：`weight` 0–1000 默认 100（对齐 MJ `--sw` 同量纲），不参与文本渲染，只作为 advisory 里记录的元数据——调研没证实权重能线性折算成 tag 权重，不臆造。
- **rating 门控**：preset.rating 高于会话 rating 时拒绝并 advisory `style_preset_rating_blocked`。
- **互斥纪律**（MJ 官方「风格 id 与自由文本风格词互斥」）：`preset_id` 存在时 `freeform` cap 降到 1，且 advisory `style_freeform_capped`。

### 2.4 negative 三分区（anima）

```ts
NEGATIVE_ZONES = {
  global:  { cap: 6, seeds: ['worst quality','low quality','artist name','blurry','jpeg artifacts'] },
  style:   { cap: 4, from: 'style preset negative_hints' },
  subject: { cap: 4, from: 'blueprint.negative.subject' },
}
```

- 渲染顺序 global → style → subject（确定性，槽位权重 900 起递增）；
- `chromatic aberration` 从 `mandatoryNegative` 移除：NoobAI 官方把它当**正向**风格词，放在 negative 会与自身的正例对抗。改为 `style` 分区可选项，由风格预设自己决定。
- **向后兼容**：旧蓝图 `negative_hints: string[]` 视为 `subject` 分区 + 超量部分回落 global，机审不新增失败点。

### 2.5 h3 镜头字段化

`H3Shot` 新增 5 个 optional 字段，全部确定性投影进 `what` 文本（不进 `camera`，`camera` 语义是「摄影机回应 + 观看动机」）：

| 新字段 | 取值 | 投影位置 |
|---|---|---|
| `shot_size` | EWS/WS/FS/MWS/MS/MCU/CU/ECU | `what` 前缀 |
| `camera_angle` | eye_level/high/low/overhead/dutch/pov/ots | `what` 前缀（与 shot_size 分列，禁止混为一谈） |
| `lens` | `{ focal_length_mm }` 或 `"85mm"` | `what` 前缀 |
| `lighting` | `core.lighting` 同型 | `what` 尾（光线质感收尾） |
| `transition` | cut/dissolve/fade/wipe/none | 由 `buildShotLines()` 决定是否发 `the camera cuts to` |

**硬纪律**（调研实证）：
1. `shot_size` 与 `camera_angle` 分开存：`ots`/`pov` 属机位不属景别梯级，混在一起时「OTS 是不是比 MCU 大」无解。
2. `transition: 'none'` 表示与上一镜是连续动作（不切），`buildShotLines` 必须发射 `the camera remains fixed` 或省略切点动词；禁止在没有新信息时切镜。
3. 运镜必须有锚定物：`camera` 字段非空但 `what` 里没有可跟随对象时，机审发 advisory `camera_without_anchor`。

---

## 3. 实施分解（4 批）

| 批 | 内容 | 文件 |
|---|---|---|
| P1 | 蓝图深度字段 + 类型 + 容错校验 | `blueprint-semantic-schema.ts` |
| P2 | 确定性渲染层 | 新增 `blueprint-depth.ts` |
| P3 | anima 接线：风格预设 + negative 分区 | `pack.ts` / `fallback.ts` / `policy.ts` / 新增 `depth.ts` |
| P4 | h3 镜头字段 + 投影 | `h3-shots.ts` / `h3/dialect/index.ts` |

每批独立可编译、独立加测试，任一失败可单独回滚。

---

## 4. 验收判据（机器可判）

1. `npx tsc --noEmit` 退出 0；
2. `npx vitest run` 全量通过，`passed` 数不低于 1674（只增不减），`failed = 0`；
3. 新增字段缺省时，所有既有 golden 输出逐字节不变（`deterministicCompose` 与 `compileAnima` 的输出在无新字段输入下必须与改动前完全一致）；
4. `core.style.preset_id` 给一个真实存在的预设 id（如 `mckinsey-partner` 若存在，否则任取 82 个之一），出稿的 positive 必须包含该预设 `fragments.image` 的非空子串；
5. `core.style.preset_id` 给不存在的 id，出稿仍成功且有 advisory `style_preset_unknown:<id>`；
6. h3 给 `shot_size:'mcu'` + `camera_angle:'low'`，产出的 prompt 里 `what` 文本必须同时含 MCU 与 low angle 的渲染词，且两者在文本中顺序固定（景别在前）；
7. negative 三分区渲染顺序为 global → style → subject，任一区超 cap 时截断而不报错。

---

## 5. 待确认（不擅自决定）

1. `score_7` 是否保留：需 anima 底模官方 model card，未取到。
2. `min:20` 是否下调：下调改变既有出稿密度，属产品口径，需拍板后才动。
3. 是否给出稿加「逐 tag 过 catalog_search 的别名归一」（GUntilB 证明能修别名/人名顺序/未知 tag）：建议先做只读探针统计最近 N 次出稿的可修数量再决定，不先接线。
4. S1 作者模型的输出 schema（`pack.ts` 的 `semanticSchema`）尚未开放 §2.1 的九组字段：该 schema 在 `core` / `composition` 上声明了 `additionalProperties: false`，且 `ANIMA_SEMANTIC_RULES` 没有对应的填写指引。因此当前纵深字段的可达入口只有「调用方显式提供蓝图」与 `blueprint_id` 增量两条，S1 自产蓝图为空。开放它属于提示词工程改动（会改变既有出稿分布），不在本轮四条验收判据内，需单独拍板后再动。
