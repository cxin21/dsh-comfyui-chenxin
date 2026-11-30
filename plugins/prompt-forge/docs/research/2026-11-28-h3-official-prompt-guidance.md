# MiniMax H3 官方提示词 Skill 调研

调研日期：2026-11-28

## 结论

截至本次核对，H3 的一手提示词规范来自 MiniMax 官方仓库的 `h3-prompt-writing` Skill。它是提示词写作指南，不是完整的 H3 API 规范；其中的模式、引用语义和建议不能单独证明某个部署可接受哪些输入、媒体数量或运行行为。

主要来源：

- [官方 H3 提示词 Skill](https://raw.githubusercontent.com/MiniMax-AI/MiniMax-H3/main/skills/h3-prompt-writing/SKILL.md)
- [官方基础模式指南](https://raw.githubusercontent.com/MiniMax-AI/MiniMax-H3/main/skills/h3-prompt-writing/references/base-en.txt)
- [官方全参考模式指南](https://raw.githubusercontent.com/MiniMax-AI/MiniMax-H3/main/skills/h3-prompt-writing/references/ref-en.txt)
- [官方变更 PR #44](https://github.com/MiniMax-AI/MiniMax-H3/pull/44)

本地已有历史快照 [`2026-11-22-issue-19-h3-official-skill-snapshot.md`](2026-11-22-issue-19-h3-official-skill-snapshot.md)：当时记录仓库 HEAD `199b7d0e1fd95e7b3eafa8c15eca692534142427`，Skill 最近一次内容变更为 2026-08-15 合入的 PR #44，未发现 release/tag。引用时应表述为该仓库 Skill 及快照，不要称为某个正式 API 版本说明。

## 模式差异与锚点

官方将 T2VA、I2VA、FL2VA、L2VA 和 Ref2VA 视为不同写作模式，应按模式说明参考素材如何参与生成。

- **I2VA 单图**：将 `Picture 1` 当作目标视频 `0.00` 秒的首帧并从该画面连续发展，保持人物身份、衣着、颜色、关键物件和空间关系。官方对齐句式为：`For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.` 动作描述可按首帧锚点、动作开始、连续发展、结果或反应组织。
- **FL2VA 首尾图**：首图锚定开场，末图锚定结尾，写清两者间可见的连续变化。指南称其通常倾向单镜头；只有用户明确要求时才写切镜，并使最后一镜到达末帧。
- **L2VA 末图**：末图只约束最后时刻。提示从合理的前态开始，描述逐步收敛至末图的路径。
- **Ref2VA 全参考**：固定六段并按序输出：`subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music`。标签在各段必须保持同一含义。

基础模式的分镜时间戳严格递增并位于目标片长内；首镜 `[Shot 1]` 不写时间戳，后续镜头使用形如 `[Shot 2] At 00:03.500, ...` 的位置。提示应将运镜自然写入镜头动作，具体说明运动方式、幅度和速度。Skill 建议 4–15 秒，并强调具体视听细节优于只写 “cinematic” 或 “beautiful”；这属于提示写作建议，不是已核验的 API 时长限制。

## 主体、画面、视频和音频引用

- **`<Subject N>`**：可复用的可见内容实体，例如人物、物体、场景、衣着、效果/风格、动作、表情或姿态。一个主体可由多个资产共同定义；同一图像也可能定义多个主体。只用图片作角色、服装、场景或风格参考时，不要仅因它是图片就创建 `<Picture N>`。
- **`<Picture N>`**：仅在图片实际充当首帧、关键帧、末帧、编辑关键帧或构图锚时使用，并说明镜头/时间映射，以及它提供的构图、视点、主体位置或镜头顺序信息。
- **`<Video N>`**：表示整片级来源关系，例如视频剪辑源、续接源或镜头结构/运镜/切点/节奏参考。视频中要复用的可见人物、物件或场景还应独立定义为 `<Subject N>`。只借鉴运镜、节奏或切点时通常属于 reference generation，不自动等同于剪辑或续接。
- **`<Audio N>`**：只在用户明确要求复制或参考音频信号时使用，例如复制音乐/对白/音效、参考音乐风格/音色/节拍或维持音频连续性。普通参考视频自带声音不意味着自动建立 `<Audio N>`。

Ref2VA 的可见内容保留关系应区分 `fully_preserved`、`partially_preserved`、`attribute_transfer`、`weak_reference`；音频关系应区分 `fully_copy`、`partially_copy`、`reference`、`weak_reference`。任务前缀可以组合使用 `[reference generation]`、`[keyframe completion]`、`[video editing]`、`[video continuation]`、`[audio reuse]`、`[audio reference]`，但应有用户意图或素材映射支撑，不能由模型仅凭文件类型推断。

## 声音、音乐与人物/场景

`overall_soundscape` 描写环境音、动作声和非语言人声。`non_diegetic_music` 描写角色听不到、仅观众听到的配乐，重点写配器、速度、节奏与动态变化，而不是抽象情绪。角色能听见的音乐属于镜头内声音事件。若对白/歌词由目标角色发出，音频定义中的 speaker ID 应沿用对应角色 ID，不应另行编号。

人物、场景、服饰和角色关系均可在 `subject_definitions` 中明确建立并保持跨镜一致。视频来源中被引用的主体也应显式绑定到角色/场景定义；引用计划需分别记录资产的媒体类型、在任务中的角色、所锚定镜头/时间、引用属性及保留关系。来源素材缺少标签、锚点或用户意图时应保留为未确定/缺口，不能创造不存在的路径或猜测剪辑意图。

## 对本仓库实现的启示与边界

本仓库的 `plugins/prompt-forge/src/packs/h3/dialect/ir-schema.ts` 已表达主体、场景、音景和 reference-plan 字段；`reference-planner` 应把资产媒体类型和语义角色分开，并按真实输入生成 `<Subject N>` / `<Picture N>` / `<Video N>` / `<Audio N>` 映射。视频素材的续接、编辑源和镜头结构参考不能只由 `kind: video` 推断；在没有用户指示或可验证映射时，输出 gaps/待补充信息。

官方 Skill 涵盖 Ref2VA 写法，但不证明现有 H3 工作流/API 接受 `video-to-video` 输入，也不证明本地 Python 端口给出的图片/视频/音频数量与时长限制。那些限制属于本地实现/模型元数据，须分别标注。Civitai 上的名称相近视频或 Illustrious 示例不能当成 H3 官方能力或质量基准。
