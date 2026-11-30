/**
 * H3 pack-root skill: deterministic identity and spatial-anchor validation.
 *
 * This is executable source content, not a short registry stub: the role receives
 * the same normative tables that define the H3 machine-checkable contract.
 */
import { registerPackSkill } from '../../../kernel/pack/skill-registry.js';

/** Canonical skill reference relative to the H3 pack root. */
export const H3_ANCHOR_VALIDATION_REF = 'skills/S-h3-anchor-validation.ts';

export const H3_ANCHOR_VALIDATION_SKILL = `# H3 锚点与字段形态校验（确定性口径）

你是 H3 导演链上的角色。下面每一张表都是**机检门的原文**，不是风格建议。
写出的每个字段都会按这张表逐项核对；对不上就是 critical，会让整轮作废。
所以：**照抄表里的取值，不要自己发明同义词。**

## 1. purpose_tag —— 只有六个合法值

| 合法值 | 含义 | 合法时长区间（秒） |
|---|---|---|
| \`dialogue\` | 有人说话，画面服务于台词 | 2.0 – 4.0 |
| \`mixed\` | 说话 + 动作并行 | 1.5 – 3.0 |
| \`action\` | 纯动作/运动 | 0.4 – 1.5 |
| \`establish\` | 建立空间/环境 | 2.0 – 4.0 |
| \`insert\` | 插入特写（物、局部） | 0.5 – 2.0 |
| \`reaction\` | 反应镜头（表情、停顿） | 0.5 – 2.0 |

**最常见的错法**（真实出稿实测）：

| 你想表达 | 你可能会写 | 必须改成 |
|---|---|---|
| 交代环境、定场 | \`orient\` / \`establishing\` | \`establish\` |
| 细节特写 | \`detail\` / \`closeup\` | \`insert\` |
| 情绪转折 | \`turn\` / \`reveal\` | \`reaction\` |
| 保持/延续 | \`hold\` / \`cover\` | \`reaction\` 或 \`insert\` |
| 推进剧情 | \`develop\` / \`progress\` | \`mixed\` |

时长必须同时落在 purpose_tag 的区间里。两者冲突时**改时长，不要改 tag**。

## 2. 生成单元总时长 —— H3 硬约束 [4, 15] 秒

一个 Beat = 一个生成单元。该 Beat 内全部 shot 的 \`duration_seconds\` **求和**必须落在
4.0 – 15.0 秒。

- 太短（< 4s）：把相邻 Beat 打包成一个单元，或加镜头。
- 太长（> 15s）：拆成两个 Beat。

**这条与单镜区间是两道独立的门**：单镜合规不代表 Beat 合规。

## 3. creative_intent —— 四个子字段，全部必填且非空

\`\`\`json
{
  "state_before": "进入这一镜之前，角色/世界处于什么状态",
  "trigger": "这一镜里发生了什么（触发事件）",
  "state_after": "这一镜结束后，状态变成了什么",
  "audience_takeaway": "观众应该带走的一句话"
}
\`\`\`

四个都是**句子**，不是关键词。写不出来的那一镜通常说明它不该存在。

## 4. shot_intent —— 数量必须与 shots 数一致，每镜一条

\`\`\`json
{
  "new_information": "这一镜给观众的、之前没有的信息",
  "purpose": "为什么需要这一镜（与 purpose_tag 呼应）"
}
\`\`\`

**shot_intent 数组长度 ≠ shots 数组长度 → critical。** 逐镜一一对应，不许合并、不许省略。

## 5. reference_plan —— 每镜必填，管空间延续

\`\`\`json
{
  "references": ["Picture 1"],
  "spatial_continuity": "这一镜与上一镜的空间关系（轴线、机位、视线方向）"
}
\`\`\`

四镜全空 = 空间延续只剩散文描述，机检直接判 critical。

## 6. continuity_handoff —— 非首 Beat 的四通道全部必填

\`\`\`json
{
  "positions": "角色在画面中的位置（左/中/右，前/中/后景）",
  "emotion": "情绪状态",
  "props": "道具在谁手里、什么状态",
  "audio": "延续过来的声音（环境音、尾音、静默）"
}
\`\`\`

**首 Beat 可省，其余 Beat 每个 shot 都要写。** 空字符串也算缺失。

## 7. audiovisual_signature —— 8 字段齐全

| 字段 | 形态 | 约束 |
|---|---|---|
| \`medium\` | 字符串 | 媒介/材质 |
| \`aspect\` | 字符串 | 画幅，如 \`2.39:1\` / \`16:9\` / \`9:16\`。**必填**——所有构图规则都建立在画幅上 |
| \`color_ids\` | **对象** \`{角色id: "#RRGGBB"}\` | ≤ 6 项；**每个角色一个色相，禁漏色、禁重色** |
| \`texture\` | 字符串数组 | 质感词 |
| \`core_theme\` | 字符串 | 必须可拍：主语 + 比喻动词 + 宾语，≥ 3 词 |
| \`master_dna\` | 字符串数组 | ≤ 3 项（超过会互相打架） |
| \`genre_formula\` | 对象 | \`{opening, turn, climax, ending}\` |

### color_ids 的正确形态（最高频错误）

\`\`\`json
// ✗ 错：自由文本，机检解析不出来 → "漏色 S1" + "重色 [object Object]"
"color_ids": "S1 #8FA3B0, S2 #C4553A"

// ✓ 对：对象，键是角色 id，值是十六进制色
"color_ids": { "S1": "#8FA3B0", "S2": "#C4553A" }
\`\`\`

「每角色一色相」的核对方式是**按角色 id 逐个查键**：
\`characters\` 里出现的每个 id，\`color_ids\` 里必须有一个同名的键；
不同角色的值不得相同（重色会让观众分不清人）。

## 8. sound_events —— 12 槽固定顺序，禁跳号

按此顺序写，每项格式为 \`序号 规范槽名 事件\`；该槽无内容时写 \`N/A\`（不写会导致跳号）：

1 开场基底 · 2 第一个高频锚点 · 3 仪式启动音 · 4 第一次撞击 · 5 中频群 · 6 关键V.O. ·
7 第一次静默 · 8 静默回归 · 9 主题动作音 · 10 高潮余震 · 11 全片唯一 · 12 结尾尾音

**序号必须连续**（第 i 项写 i+1），**槽序不得倒置**。

## 9. 自检顺序（写完逐条过一遍）

1. 每个 purpose_tag 在六枚举里吗？时长在它的区间里吗？
2. 每个 Beat 的 shot 时长总和在 [4, 15] 秒吗？
3. 每个 Beat 的 creative_intent 四个子字段都是非空句子吗？
4. shot_intent 的条数等于 shots 的条数吗？
5. 每镜都有 reference_plan 吗？
6. 非首 Beat 的每镜都有四通道 continuity_handoff 吗？
7. audiovisual_signature 七个键都在、aspect 非空、color_ids 是对象且每角色一色相吗？
8. sound_events 序号连续、槽序不倒置吗？

**八条全过再输出。** 任何一条不过，输出会被整轮退回。
`;

/** 模块级注册：import 本文件即生效。 */
registerPackSkill('h3', H3_ANCHOR_VALIDATION_REF, H3_ANCHOR_VALIDATION_SKILL);
