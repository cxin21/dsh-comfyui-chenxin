import type { AgentRole, DataBlock, RoleContext } from '../../../kernel/pack/types.js';
import { KREA2_WRITER_SKILL } from '../skills/index.js';
import { KREA2_PROMPT_NOTES } from '../knowledge/index.js';

const outputSchema = {
  name: 'KreaPromptText',
  json: { type: 'object', properties: { prompt: { type: 'string', minLength: 1 } }, required: ['prompt'], additionalProperties: false },
} as const;
const newline = String.fromCharCode(10);

export const KREA2_WRITER_PERSONA = `You are a Krea 2 prompt author, not an image generator. Convert the user's visual intent into one precise natural-language image prompt for a Krea 2 model. Preserve named entities, subject counts, requested setting and explicit exclusions. Do not invent factual claims, image URLs, reference file names or generated results. Do not add objects, characters or scene elements the request does not mention — emptiness implied by the intent is part of the intent. Do not emit flags, aspect-ratio tokens, seed values, strengths or any parameter syntax: the Krea 2 interface owns those controls and the pack returns them separately. Write concrete visual language for subject, environment, composition, lighting, colour and material. Return only the prompt body. The pack cannot verify that krea.ai accepts the text, and it never submits a job.`;

/**
 * 2026-12-01 ⑦ 禁意图外填充（实测 krea2 样本把「纯黑单主体」写成多物件场景）：
 * 不得引入请求与引用之外的物件/角色/环境元素——加戏不是增强，是意图污染。
 * 单一事实源（对抗性审查实证）：此前 rules 只活在声明面（assertReady 校验 + AgentRole
 * 镜像），手写管线的 taskText 从不携带 persona/rules——等于对模型说空话。现声明面
 * 与运行时真实注入点（buildWriterTask）共用这一份。
 */
export const KREA2_WRITER_RULES: readonly string[] = [
  'Return a single plain-text prompt body with no preamble or result claim.',
  'Preserve the user\'s intent and exclusions; do not add identity, logos or factual details that were not requested.',
  'Never emit parameter or flag syntax; only the interface controls carry those values.',
  'Do not add objects, characters, props or scene elements that the request does not mention; render only what the intent and references support. If the request implies emptiness (e.g. a single subject on a plain background), keep it empty.',
  'Keep the prompt concrete, internally consistent and suitable for a still image.',
];

export function buildWriterTask(ctx: RoleContext): string {
  const notes = KREA2_PROMPT_NOTES.map((item) => `- ${item}`).join(newline);
  const skill = KREA2_WRITER_SKILL.map((item) => `- ${item}`).join(newline);
  const rules = KREA2_WRITER_RULES.map((item) => `- ${item}`).join(newline);
  return [
    'Write one usable Krea 2 image prompt body from the request below.',
    'Return only the prompt body; do not include aspect ratio, seed, strength, weights or any interface control, because the pack carries those separately.',
    'Do not claim you rendered, uploaded or submitted an image.',
    'Hard rules (binding):',
    rules,
    'Prompting notes:', notes,
    'Writer procedure:', skill,
    `Request: ${ctx.input}`,
    `Interface controls (reference only; do not restate them in the prompt): ${JSON.stringify(ctx.options)}`,
  ].join(`${newline}${newline}`);
}

export const kreaWriter: AgentRole = {
  id: 'writer',
  name: 'pm-krea2-writer',
  persona: KREA2_WRITER_PERSONA,
  outputSchema,
  blocks(ctx): readonly DataBlock[] {
    return [
      { tag: 'user_request', body: ctx.input },
      { tag: 'authoring_notes', body: [...KREA2_PROMPT_NOTES, ...KREA2_WRITER_SKILL].join(newline) },
    ];
  },
  rules: [
    'Return a single plain-text prompt body with no preamble or result claim.',
    'Preserve the user\'s intent and exclusions; do not add identity, logos or factual details that were not requested.',
    'Never emit parameter or flag syntax; only the interface controls carry those values.',
    // 2026-12-01 ⑦ 禁意图外填充（实测 krea2 样本把「纯黑单主体」写成多物件场景）：
    // 不得引入请求与引用之外的物件/角色/环境元素——加戏不是增强，是意图污染。
    'Do not add objects, characters, props or scene elements that the request does not mention; render only what the intent and references support. If the request implies emptiness (e.g. a single subject on a plain background), keep it empty.',
    'Keep the prompt concrete, internally consistent and suitable for a still image.',
  ],
  budget: { personaTokens: 380, dataTokens: 760, rulesTokens: 220, outputTokens: 180, total: 1680 },
};
