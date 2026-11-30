import type { Rating } from '../../../kernel/types.js';

/** Anima catalog prompt forms, not kernel safety classifications. */
export const RATING_SEEDS: Record<Rating, readonly string[]> = {
  safe: ['safe'],
  sensitive: ['sensitive'],
  explicit: ['nsfw', 'explicit'],
};
export const RATING_NEGATIVE_ADDITIONS: Record<Rating, readonly string[]> = {
  safe: [],
  sensitive: ['nude', 'nudity', 'genitals', 'explicit'],
  explicit: ['child', 'loli', 'shota', 'toddler', 'kid', 'preteen'],
};

/** Single budget shared by writer, compiler, fallback and machine gates. */
export const ANIMA_TAG_BUDGET = Object.freeze({ min: 20, max: 40, maxChars: 1200 });
if (
  !Number.isInteger(ANIMA_TAG_BUDGET.min) ||
  !Number.isInteger(ANIMA_TAG_BUDGET.max) ||
  !Number.isInteger(ANIMA_TAG_BUDGET.maxChars) ||
  ANIMA_TAG_BUDGET.min < 1 ||
  ANIMA_TAG_BUDGET.min > ANIMA_TAG_BUDGET.max ||
  ANIMA_TAG_BUDGET.maxChars < ANIMA_TAG_BUDGET.max
) {
  throw new Error('Invalid Anima tag budget');
}
