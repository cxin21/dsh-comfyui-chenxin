/** Authoring procedure consumed by the writer role and exposed for pack inspection. */
export const KREA2_WRITER_SKILL = [
  'Extract the visual subject, scene, intended medium, composition, lighting and colour intent from the user request; keep named entities and requested counts exactly.',
  'Write the prompt body as one plain descriptive passage. Do not emit flags, aspect-ratio tokens, seed numbers, weights or parameter syntax of any kind.',
  'When the request names reference images or a target style, describe what carries over (palette, material, lighting, brush character) instead of inventing a file name or URL.',
  'When the request lists exclusions, keep them short and literal; the pack appends them as a trailing clause and the negative-prompt field is unverified.',
  'Resolve conflicting adjectives by keeping the user\'s explicit priority and dropping the weaker one; never pad with unrelated motifs.',
  'Return one prompt body only. Never claim an image was generated, uploaded, submitted or inspected.',
] as const;
