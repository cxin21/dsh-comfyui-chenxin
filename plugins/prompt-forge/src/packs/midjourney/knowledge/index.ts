/** Pack-owned reference notes. These are instructional, not a live service capability check. */
export const MIDJOURNEY_PROMPT_NOTES = [
  'A prompt body should identify the main subject and meaningful scene details before trailing parameters.',
  'The aspect-ratio parameter is written --ar WIDTH:HEIGHT; this pack emits that long-standing spelling only.',
  'The structured parameter subset is --ar, --chaos, --stylize, --quality, --seed, --raw, and --no.',
  'The pack checks structural types and safe numeric form, not model/version-specific ranges or remote acceptance.',
  'Negative text is emitted through --no; the pack does not present it as a separate native negative-prompt field.',
  'Image generation, image references, personalization, model versions, and account entitlements are outside this pack.',
] as const;

export const MIDJOURNEY_OFFICIAL_REFERENCES = [
  'https://docs.midjourney.com/hc/en-us/articles/32859204029709-Parameter-List',
  'https://docs.midjourney.com/hc/en-us/articles/32023408776205-Prompt-Basics/',
  'https://docs.midjourney.com/hc/en-us/articles/31894244298125-Aspect-Ratio',
] as const;

export const midjourneyKnowledge = {
  kind: 'authoring-notes',
  notes: MIDJOURNEY_PROMPT_NOTES,
  references: MIDJOURNEY_OFFICIAL_REFERENCES,
} as const;
