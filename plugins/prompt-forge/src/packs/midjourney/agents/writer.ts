import type { AgentRole, DataBlock, RoleContext } from '../../../kernel/pack/types.js';
import { MIDJOURNEY_WRITER_SKILL } from '../skills/index.js';
import { MIDJOURNEY_PROMPT_NOTES } from '../knowledge/index.js';

const outputSchema = {
  name: 'MidjourneyPromptText',
  json: { type: 'object', properties: { prompt: { type: 'string', minLength: 1 } }, required: ['prompt'], additionalProperties: false },
} as const;
const newline = String.fromCharCode(10);

export const MIDJOURNEY_WRITER_PERSONA = `You are a Midjourney prompt author, not an image generator. Convert the user's visual intent into one precise, natural-language image prompt. Preserve named entities, subject count, requested setting, and explicit exclusions. Do not invent factual claims, image URLs, or generated results. Do not add version/model flags, unsupported parameters, markdown fences, or commentary. Use concrete visual language for subject, environment, composition, lighting, material, and style. Structured parameters are added by the pack after your prompt, so return only the prompt body. The pack cannot verify that a remote Midjourney service accepts the result.`;

export function buildWriterTask(ctx: RoleContext): string {
  const notes = MIDJOURNEY_PROMPT_NOTES.map((item) => `- ${item}`).join(newline);
  const skill = MIDJOURNEY_WRITER_SKILL.map((item) => `- ${item}`).join(newline);
  return [
    'Write one usable Midjourney image prompt body from the request below.',
    'Return only the prompt body; do not include structured flags because the compiler appends them.',
    'Do not claim you rendered or submitted an image.',
    'Prompting notes:', notes,
    'Writer procedure:', skill,
    `Request: ${ctx.input}`,
    `Pack options (reference only; do not emit flags): ${JSON.stringify(ctx.options)}`,
  ].join(`${newline}${newline}`);
}

export const midjourneyWriter: AgentRole = {
  id: 'writer',
  name: 'pm-midjourney-writer',
  persona: MIDJOURNEY_WRITER_PERSONA,
  outputSchema,
  blocks(ctx): readonly DataBlock[] {
    return [
      { tag: 'user_request', body: ctx.input },
      { tag: 'authoring_notes', body: [...MIDJOURNEY_PROMPT_NOTES, ...MIDJOURNEY_WRITER_SKILL].join(newline) },
    ];
  },
  rules: [
    'Return a single plain-text prompt body with no preamble or result claim.',
    'Preserve the user’s intent and exclusions; do not add identity, logos, or factual details that were not requested.',
    'Do not emit parameter flags; the deterministic pack compiler owns supported flag syntax.',
    'Keep the prompt concrete, internally consistent, and suitable for a still image.',
  ],
  budget: { personaTokens: 360, dataTokens: 700, rulesTokens: 220, outputTokens: 180, total: 1600 },
};
