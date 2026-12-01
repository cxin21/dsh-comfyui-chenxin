/** Pack-owned reference notes. These are instructional, not a live service capability check. */
export const KREA2_PROMPT_NOTES = [
  'Krea 2 is driven from a web interface: the prompt body is plain natural language and the controls (aspect ratio, resolution, model variant, style strength, seed) are separate fields.',
  'The pack therefore never writes flag syntax into the prompt body; structured options are returned beside the text.',
  'The only aspect ratios this pack will emit are 1:1, 4:3, 3:2, 16:9, 2.35:1, 4:5, 2:3 and 9:16; anything else is rejected rather than guessed.',
  'Krea 2 is described publicly as having two variants — a photographic one and an illustration/anime one — so the variant is recorded as a control, not baked into the prompt wording.',
  'A negative-prompt field was not verified; exclusions are collected separately and appended as a plain trailing clause with an audit note.',
  'Style references are supplied as written descriptions with an optional strength between 0 and 1; this pack never receives image bytes and cannot verify how closely a result matches them.',
  'Image generation, account entitlements, credit costs and the exact slider ranges are outside this pack.',
] as const;

export const KREA2_REFERENCE_CAVEAT =
  'Parameter values here are authored conservatively. The third-party page https://krea2.io/zh was the only source retrieved for the option set; https://www.krea.ai/models could not be read during authoring, so treat ranges as unverified.';

export const krea2Knowledge = {
  kind: 'authoring-notes',
  notes: KREA2_PROMPT_NOTES,
  references: ['https://krea2.io/zh', 'https://www.krea.ai/'] as const,
} as const;
