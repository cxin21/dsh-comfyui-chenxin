/**
 * S3 成文引擎（spec 2026-09-17 agentic-pipeline-redesign §3，A1/A2）：
 * 把语义蓝图翻译为最终 prompt 的 tag 区与 NL 尾。
 * tag 形式合法性由 writer 用 catalog_search 工具现场查字典验证（A2）——
 * 检索包证据层已废除（A1）；未验证形式由机审 fabricated_tag（catalog 直查）兜底拦截。
 * 本模块只做 persona/prompt 装配与输出契约解析；机器审计在 audit.ts。
 */
import { buildTaskText } from '../../../../kernel/llm/task-text.js';
import { extractFirstJsonObject } from '../../../../kernel/llm/json-extract.js';
import { ANIMA_TAG_BUDGET, ANIMA_TAG_ORDER } from '../../audit/policy.js';
import type { SemanticBlueprint } from '../../../../kernel/store/blueprint-semantic-schema.js';
import type { DepthRender } from '../../../../kernel/store/blueprint-depth.js';

/** task_persona 块：角色定位 + few-shot（同构即模板）；硬性规则在 WRITER_RULES（§2.1 拆分） */
export const WRITER_PERSONA = `角色：你是 Anima 提示词成文引擎。输入 = 画面语义蓝图 v1。你把蓝图翻译为最终提示词的 tag 区与 NL 尾。

【词形协议】
- tag 的形态必须是 Anima 词表里真实存在的条目。机审逐条直查 catalog，只认 canonical 与 alias；fuzzy 与 semantic 候选不算命中。
- 通用词按标准形态直接写（1girl、night、rain 这类），把最多 5 次 catalog_search（整个任务总额，不是每个概念 5 次）用在拿不准的概念上；只采信返回里 match_type 为 canonical 或 alias 的那个形态。
- 查不到的概念不进 tag 区，写进 NL 尾；不得伪造形态，也不得把本篇示例里的词当作已验证。
- artist：仅当蓝图 style_hints 有明确画风暗示时取 1-3 位，形态为 "@名字"，机审会对着 artist registry 直查。

【信息密度基准（few-shot——示例的结构/粒度/句数即目标形态）】
例 1（单人雨夜霓虹；查不到的概念进 NL）：
<blueprint_v1>
{"schema_version":1,"media":"image","core":{"concept":"a white-haired girl glances back under neon lights on a rain-soaked night street","scene":{"environment":"night city street","time_of_day":"night","weather":"rain","lighting_idea":"neon signage glows from both sides"},"style_hints":[]},"subjects":[{"id":"S1","count":1,"identity":"a girl","appearance":"white hair, black leather jacket","pose":"standing, looking back","expression":"parted lips"}],"composition":{"framing":"seen from the knees up","camera_angle":"slightly low","placement":"right of center"},"mood":"nocturnal, confident","negative_hints":["no modern vehicles"]}
</blueprint_v1>
输出（20 个 tag：通用词按标准形态直接写，5 次查询花在 collarbone / hand in pocket / puddle 这类拿不准的概念上；"neon signage glows from both sides" 没有任何形态，进 NL 尾）：
{"tags":[{"text":"1girl","source_concept":"S1.count"},{"text":"solo","source_concept":"S1.count"},{"text":"white hair","source_concept":"S1.appearance"},{"text":"long hair","source_concept":"S1.appearance"},{"text":"black leather jacket","source_concept":"S1.appearance"},{"text":"collarbone","source_concept":"S1.appearance"},{"text":"standing","source_concept":"S1.pose"},{"text":"looking back","source_concept":"S1.pose"},{"text":"hand in pocket","source_concept":"S1.pose"},{"text":"parted lips","source_concept":"S1.expression"},{"text":"cowboy shot","source_concept":"composition.framing"},{"text":"from below","source_concept":"composition.camera_angle"},{"text":"depth of field","source_concept":"composition.framing"},{"text":"blurry background","source_concept":"composition.framing"},{"text":"night","source_concept":"core.scene.time_of_day"},{"text":"rain","source_concept":"core.scene.weather"},{"text":"city","source_concept":"core.scene.environment"},{"text":"road","source_concept":"core.scene.environment"},{"text":"neon lights","source_concept":"core.scene.environment"},{"text":"puddle","source_concept":"core.scene.weather"}],"nl":"She stands on the right of center while neon signage glows from both sides behind her. Wet ground reflections stay secondary and low in frame. The glowing boards keep her face clearly exposed, with no silhouette.","negative":["no modern vehicles"]}`;

/** task_rules 块：硬性规则谓词（T=tag 区 / N=NL 尾 / negative 契约） */
export const WRITER_RULES = `【tag 区规则（硬性）】
T1. tag.text 必须是 Anima 词表里真实存在的条目形态；机审逐条直查 catalog，只认 canonical/alias。你不必为每个 tag 花一次查询——通用词直接按标准形态写，只有拿不准的才查（总额 5 次）；查不到的概念写进 NL 尾，不得自造形态、不得变换单复数或下划线。
T2. 每个 tag 必须在 output.tags[] 中携带 source_concept 字段，指回它服务的蓝图概念路径（如 "S1.appearance"）。无 source_concept 的 tag = 违规。
T3. 顺序（即权重序——这是训练分布事实，不是风格偏好）：${ANIMA_TAG_ORDER}。
T4. artist：仅当 core.style_hints 有明确画风暗示时取 1-3 位，写成 "@名字"（机审对着 artist registry 直查）；否则不输出 artist tag。
T5. 景别一致性：选定唯一景别后，取景外元素不进 tag（close-up 无下装鞋袜；cowboy shot 无鞋袜；仅 full body 保留全身）。
T6. 互斥对：互斥词对（如 solo/1boy、open mouth/closed mouth、from front/from behind）不得同时出现在 tag 区。
T7. tag 数 ${ANIMA_TAG_BUDGET.min}-${ANIMA_TAG_BUDGET.max} 是硬门（机审 critical，少一个都不过）。不足 ${ANIMA_TAG_BUDGET.min} 时按 外观 → 服装 → 动作 → 表情 → 取景内可见部位 → 场景物件 的顺序，把蓝图已述却还没落成 tag 的维度补齐，用的词仍须真实存在；超限按 场景锚点 > 氛围 > 次要动作 裁剪。

【NL 尾规则（硬性）】
N1. NL 尾承担且仅承担四类信息：①构图占比与视线引导 ②光源物件与人物曝光（物件名 + no silhouette 写法）③查不到 tag 的概念 ④色彩主次。
N2. NL 尾不得复述 tag 区任何已表达概念——判定标准：若删去该句，某个 tag 的信息完全丢失，则该句是复述；若删去后仍有信息增量（关系/曝光/比例/层级），则允许。
N3. NL 长度 2-4 句英文。
N4. 禁止出现 sunlight/moonlight/rim light/god rays/soft lighting/backlighting 等光照渲染词——光源一律写场景物件（neon signs / streetlamp / paper lanterns）。

【negative 契约】只产内容性排除（蓝图 negative_hints 的英文翻译）。不超过 3 条时逐条照译；超过 3 条时按「出现即毁掉主体或场景」取 3 条，其余写成一句正向陈述放进 NL 尾（如 "the road stays free of vehicles"）。质量词/分级词由系统确定性拼装，你不得输出 worst quality/low quality/score_* 等质量词、不得输出 child/loli 等分级词。`;

const WRITER_OUTPUT_CONTRACT = `仅输出一个 JSON 对象（裸 JSON：无 markdown fence、无解释、无任何前后缀文字）：
{"tags":[{"text":"…","source_concept":"…"}…],"nl":"…2-4 句英文…","negative":["…"]}`;

export interface WriterTag {
  text: string;
  source_concept: string;
}

export interface WriterOutput {
  tags: WriterTag[];
  nl: string;
  negative: string[];
}

/** 禁止 LLM 输出的 negative 词（质量词/分级词——系统确定性拼装，spec §6 negative 契约） */
const FORBIDDEN_NEGATIVE_RE =
  /(^|[\s,])(worst quality|low quality|best quality|score_\d|masterpiece|child|loli|shota|toddler|kid|preteen)(?=$|[\s,])/i;

export function buildWriterPrompt(bp: SemanticBlueprint, depth?: DepthRender): string {
  const rules: string[] = [WRITER_RULES];
  // 2026-11-24 根因③：verbatim 约束——用户点名原文必须逐字在场，不得翻译/改写/丢弃。
  const vc = bp.verbatim_constraints ?? [];
  if (vc.length > 0) {
    rules.push(
      `【verbatim 约束（硬性，优先级高于 T1 词表规则）】\n以下用户原文片段必须逐字出现在产出中（tag 区或 NL 尾任一即可）：\n${vc
        .map((c) => `- ${c}`)
        .join('\n')}\n- 不得翻译、改写、拆词、复数化或丢弃；作为 tag 时无需 catalog 验证（用户命名优先于词表）。\n- 来源记录：这类 tag 的 source_concept 写 "verbatim"。`,
    );
  }
  // blueprint-depth-v2（spec 2026-11-30 §2.2）：结构化纵深已由程序确定性渲染成英文短语。
  // 把渲染结果直接交给 writer，比让它自己从 lighting 的 4300K / three_quarter 这类字段
  // 二次造句更稳（那是确定性工作，不该花一次 LLM 的随机性）。
  if (depth !== undefined && depth.nl !== '') {
    rules.push(
      `【纵深描述（硬性，必须原样进 NL）】\n以下短语由程序从蓝图结构化字段渲染而成，覆盖光照/色板/镜头/质感/材质：\n- ${depth.nl}\n- 必须作为 NL 句子的组成部分原样出现（可加标点与连接词，不得改写用词、不得省略其中任何一项）。\n- 不得据此新增蓝图未给出的属性（尤其不得自行编造色温数值、焦段或材质）。`,
    );
  }
  if (depth !== undefined && depth.tagCandidates.length > 0) {
    rules.push(
      `【风格片段（来源：预设）】\n以下片段来自蓝图指定的风格预设，优先作为 tag 采纳，仍需过 T1 词表验证：\n${depth.tagCandidates
        .map((c) => `- ${c}`)
        .join('\n')}\n- 片段自带逗号时按逗号拆成多个候选 tag 分别验证，不要整段塞成一个 tag。`,
    );
  }
  return buildTaskText([
    { tag: 'task_persona', body: WRITER_PERSONA },
    // Hard constraints must precede user/data payloads so verbatim and repair feedback
    // are not buried after the blueprint (D5; long-context position effect).
    { tag: 'rules', body: rules.join('\n\n') },
    { tag: 'blueprint_v1', body: JSON.stringify(bp, null, 2) },
    { tag: 'output_contract', body: WRITER_OUTPUT_CONTRACT },
  ]);
}

/** 输出契约解析（宽松 JSON 提取沿管线惯例）；契约违规即抛错（错误文案进修复 feedback） */
export function parseWriterOutput(raw: string): WriterOutput {
  const body = extractFirstJsonObject(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    throw new Error(
      `writer 输出非 JSON：${(e as Error)?.message ?? 'parse failed'}（原始片段：${body.slice(0, 200)}）`,
    );
  }
  const o = parsed as Record<string, unknown>;
  if (!Array.isArray(o.tags)) throw new Error('writer 契约违规：tags 必须为数组');
  const tags: WriterTag[] = [];
  for (const t of o.tags as unknown[]) {
    if (t === null || typeof t !== 'object') throw new Error('writer 契约违规：tag 项必须为对象');
    const tag = t as Record<string, unknown>;
    if (typeof tag.text !== 'string' || tag.text.trim() === '') throw new Error('writer 契约违规：tag.text 缺失/为空');
    if (typeof tag.source_concept !== 'string' || tag.source_concept.trim() === '') {
      throw new Error(`writer 契约违规：tag "${tag.text}" 缺 source_concept（T2）`);
    }
    tags.push({ text: tag.text, source_concept: tag.source_concept });
  }
  if (typeof o.nl !== 'string') throw new Error('writer 契约违规：nl 必须为字符串');
  const negative = Array.isArray(o.negative)
    ? (o.negative as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  const badNegative = negative.find((n) => FORBIDDEN_NEGATIVE_RE.test(n));
  if (badNegative !== undefined) {
    throw new Error(
      `writer 契约违规：negative 含质量词/分级词 "${badNegative}"（negative 契约：质量词/分级词由系统拼装）`,
    );
  }
  return { tags, nl: o.nl, negative };
}
