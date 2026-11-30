/** Authoring procedure consumed by the writer role and exposed for pack inspection. */
export const MIDJOURNEY_WRITER_SKILL = [
  'Extract the visual subject, scene, intended medium/style, composition, and any constraints from the user request.',
  'Resolve conflicting adjectives by preserving explicit user priorities; do not add unrelated motifs to fill space.',
  'Use a compact descriptive phrase sequence: subject and action; scene; composition; lighting/material; requested style or mood.',
  'Keep text-to-render instructions separate from parameter syntax. The compiler appends only the declared structured subset.',
  'If a requirement depends on an unimplemented feature such as image conditioning or a specific model version, do not imply it was applied; keep it in the prompt only when it is plain descriptive intent and note the limitation.',
  'Return one prompt body only. Never claim image creation, upload, submission, or output inspection.',
] as const;
