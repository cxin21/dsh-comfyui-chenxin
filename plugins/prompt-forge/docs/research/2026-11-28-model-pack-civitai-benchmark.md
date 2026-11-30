# Civitai 公共 prompt 基准：可见高赞图像与视频（Model Pack 迁移补充）

- 调研日期：2026-11-28（排名与互动数为本次查询时的动态值）
- 目标：为 `plugins/prompt-forge` 的 Model Pack 迁移补充可复核的 Civitai 用户样例；不是模型能力排名，也不证明模型包迁移质量。
- 范围：仅使用 Civitai 官方公开 API 响应和官方 API 文档。引用用户提示词时保留原文、注明上传者与来源；仅选少量样例。

## 结论：公开列表有办法取得真实高赞图的 prompt，但有条件

Civitai 官方 [Images API 文档](https://github.com/civitai/civitai-developer-docs/blob/main/site/reference/images.md)说明：`GET /api/v1/images` 支持 `sort=Most Reactions`、`period=AllTime`、`type=image|video`、`imageId` 和 `withMeta=true`；`withMeta` 默认是 `false`。`meta` 仅在上传者发布时带有生成信息的情况下存在。文档也指出常规列表仅返回公开帖子；按 `imageId` / `postId` 等筛选可能包含非公开列表可见的内容，因此 benchmark 应记录实际访问方式及响应，不能把 API 可取等同于页面公开展示。

本次核验中，最初排名列表中的图片 `meta` 为 null；按单图调用 `?imageId=…&withMeta=true` 后，两张高赞图返回了完整的 prompt 和部分生成元数据。另一张高赞图仍然返回 `meta:null`。故正确结论是“部分可取”，并非“高赞图 prompt 一律隐藏”或“一律可取”。单图 lookup 不加 `withMeta=true` 时也未返回 metadata。

## 可复核图像样例

榜单依据 [Most Reactions / AllTime 图像列表](https://civitai.com/api/v1/images?sort=Most%20Reactions&period=AllTime&limit=5&nsfw=None)；各项详情通过链接中的 `imageId` 查询并加 `withMeta=true`。点赞数是单图 `stats.likeCount`，heartCount 单独列出，不混作点赞。时间是 Civitai `createdAt`；数字为 2026-11-28 查询时可见值。

### A. Pony 图像，Stellaaa（image 12097475）

- [单图 API（含生成 metadata）](https://civitai.com/api/v1/images?imageId=12097475&withMeta=true) · [Civitai 帖子](https://civitai.com/posts/2669960)
- 作者：Stellaaa；创建时间：2024-05-10；模型架构：Pony（列表字段 `baseModel`）。
- 可见互动：17,148 likes；7,457 hearts。
- 可取生成数据：896×1152；seed `3269595310`；25 steps；Euler a Karras；CFG 7；模型 hash `67ab2fd8ec`；API 列出 Pony / SDXL LoRA 资源。该数据只反映上传者所提交的元数据，不代表所有资源实际参与推理或参数完整。
- prompt（API 原文，逐字）：

  > score_9, score_8_up, score_7_up,  san, 1girl, full body, squatting, solo, short hair, brown hair, gray eyes, headband, face paint, earrings, white sleeveless top, navy under dress, arm cuffs, fur headdress, fur cape, light-skinned female, female focus, looking at viewer, smiling, forest, (blush:1.1)  <lora:pony/twilight_style:0.8> concept art, realistic, <lora:pony/expressiveh:0.8> expressiveh, <lora:pony/kenva:0.8> knva, <lora:pony/san_pony_v4> <lora:sdxl/sinfully_stylish_sdxl>

- negative prompt（API 原文）：`score_6, score_5, score_4`。
- 可诚实比较：Pony 质量/来源标签前置、主题/属性/姿态/环境信息、LoRA 标签与权重语法；以及采样器、步数、CFG 等可见元数据。单例不构成通用最佳顺序或质量结论。

### B. Flux 图像，L10n_H34r7（image 64399178）

- [单图 API（含生成 metadata）](https://civitai.com/api/v1/images?imageId=64399178&withMeta=true) · [Civitai 帖子](https://civitai.com/posts/14356296)
- 作者：L10n_H34r7；创建时间：2025-04-11；模型架构：Flux.1 D。
- 可见互动：16,605 likes；6,085 hearts。
- 可取生成数据：832×1216；seed `588815599`；30 steps；sampler `Undefined`；CFG 2.5；clip skip 2；checkpoint version `691639`（Dev），并列有 Cinematic 1940s / Cinematic Octane LoRA 资源。
- prompt（API 原文，逐字）：

  > A close-up of a face adorned with intricate black and blue patterns. The left side of the face is predominantly yellow, with symbols and doodles, while the right side is dark, featuring mechanical elements. The eye on the left is a striking shade of yellow, contrasting sharply with the surrounding patterns. The face is partially covered by a hooded garment, cinematic_1940s cinematic_octane

- 可诚实比较：自然语言中的主体、局部色彩/图案、左右对比、服装与 LoRA 触发语；可与标签式 Pony 样例比较提示词表达格式，但不能仅凭文本判定哪一种架构或 prompt 更优。

### C. 高点赞但没有 prompt：fortylove（image 17391786）

- [单图 API（请求 metadata）](https://civitai.com/api/v1/images?imageId=17391786&withMeta=true) · [Civitai 帖子](https://civitai.com/posts/3896135)
- 作者 fortylove；创建时间 2024-06-27；Pony；14,662 likes、7,047 hearts。
- 响应明确为 `meta:null`。因此只可作为热度/架构分布记录，不可当作 prompt 文本 benchmark。它证明即使正确请求 `withMeta=true`，也不能保证上传者提供过可用 metadata。

## Civitai 视频样例与 MiniMax H3 边界

- 榜单使用 [Most Reactions / AllTime 视频查询](https://civitai.com/api/v1/images?sort=Most%20Reactions&period=AllTime&limit=5&type=video&withMeta=true)。本次前五中，视频 `60183831` 有 prompt；其他条目多为 `meta:null`。排序是 Civitai 的 reaction 排序，点赞数字是单独的 `likeCount`，不要称为“按 likes 严格排序”。
- 作者 HshiKoi，视频 60183831，创建时间 2025-04-04；6,019 likes、3,062 hearts；列表 `baseModel=Illustrious`，metadata：seed `3388724636`、30 steps、Euler a、CFG 7。其 prompt 原文为：

  > The charming smile of the girl with animal ears. Her hair is slightly fluttering, and her animal ears are quivering as she makes an extremely cute expression.

- 此条是 Civitai 上有文本 metadata 的用户视频生成样例，但 metadata 没有 MiniMax H3 标识，`baseModel` 为 Illustrious；不能据此声称它由 H3 生成，也不能作为 H3 方言的来源。**本次没有核实到可公开归因给 MiniMax H3 的 Civitai 视频 prompt。**这只描述本次查询结果，不证明 Civitai 上不存在其他 H3 示例。若要评估 H3 迁移，H3 官方例子可另作模型方言基准，不应伪装成 Civitai 用户案例。

## 可作为 benchmark 的比较维度与不可下的结论

| 可观察维度 | 本次证据能支持什么 | 不能据此声称什么 |
|---|---|---|
| 文本结构 | tag 式与自然语言式写法、属性/动作/环境细节、LoRA 字面串及权重；视频样例中的动作描述 | 不能把样例归纳成每种模型唯一正确的 prompt 模板 |
| 生成配置 | 上传者 metadata 中明确存在的分辨率、seed、steps、sampler、CFG、资源版本 | 不能确认 metadata 完整/无误、资源实际加载成功，或进行可复现实验 |
| 热度 | 查询时 likes/hearts；可以按架构与可见 metadata 状态分层抽样 | likes 是社区互动数，不是输出质量评分；不代表跨时间稳定值或因果效果 |
| 模型迁移 | 作为真实用户文本的结构与语义覆盖案例；逐项标记 metadata 缺失 | 单凭 prompt 或赞数不能评测生成图质量、prompt 与图像一致性、H3 视频运动/声音效果，或证明 Model Pack 迁移成功 |
| H3 / 视频 | Civitai 有公开视频条目与部分生成 prompt | 未发现经 metadata 证明为 MiniMax H3 的样例；不得将未标注来源的视频叫作 H3 prompt |

## 复现与资料边界

- 复现时间：2026-11-28。排名数值为该日 API 响应快照；Civitai 后续会变化。
- 排名：[图像列表](https://civitai.com/api/v1/images?sort=Most%20Reactions&period=AllTime&limit=5&nsfw=None)；[视频列表](https://civitai.com/api/v1/images?sort=Most%20Reactions&period=AllTime&limit=5&type=video&withMeta=true)。
- 单图：[12097475](https://civitai.com/api/v1/images?imageId=12097475&withMeta=true)、[64399178](https://civitai.com/api/v1/images?imageId=64399178&withMeta=true)、[17391786](https://civitai.com/api/v1/images?imageId=17391786&withMeta=true)。API metadata 在 URL 的 query 参数用 `&` 分隔；上方链接为便于 Markdown 显示，浏览器打开后应确认参数完整。
- API 文档：[`site/reference/images.md`](https://github.com/civitai/civitai-developer-docs/blob/main/site/reference/images.md)（公开访问；本文关于参数、公开帖子限制、`withMeta` 与 metadata 是否存在的判断据此）。文档写明图像 API 也接受 `type=video`，metadata `thumbnail` 是视频静帧，并不保证公开响应覆盖所有平台内容。
- 本文只转录用作小规模对照的提示词与字段；Civitai 提示词为社区上传者内容，仍受其作者权利与平台条款约束。引用时保留作者、条目链接与原始归属，不将文本包装为 prompt-forge 创作，也不批量复制其他人的 prompt。
