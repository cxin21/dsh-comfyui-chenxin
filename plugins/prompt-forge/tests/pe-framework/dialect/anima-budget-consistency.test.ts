import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ANIMA_TAG_BUDGET } from '../../../src/packs/anima/audit/policy.js';
import { TAG_BUDGET_MAX_CHARS, TAG_BUDGET_MAX_SEGMENTS } from '../../../src/packs/anima/dialect/index.js';
import { REPAIRER_PERSONA } from '../../../src/packs/anima/agents/repairer/index.js';
import { WRITER_RULES } from '../../../src/packs/anima/agents/writer/index.js';

const source = (path: string): string => readFileSync(new URL(`../../../src/${path}`, import.meta.url), 'utf8');

describe('Anima tag budget single source (Model Pack D6)', () => {
  it('keeps Anima prompt-form rating policy out of the generic kernel', () => {
    const rating = source('kernel/safety/rating.ts');
    expect(rating).not.toMatch(/export const RATING_(?:SEEDS|NEGATIVE_ADDITIONS)/);
  });

  it('keeps the compiler, audit, fallback, writer, and repairer on the pack-owned budget', () => {
    const dialect = source('packs/anima/dialect/index.ts');
    const audit = source('packs/anima/audit/rules.ts');
    const fallback = source('packs/anima/pipeline/fallback.ts');
    const writer = source('packs/anima/agents/writer/index.ts');
    const repairer = source('packs/anima/agents/repairer/index.ts');

    expect(ANIMA_TAG_BUDGET).toEqual({ min: 20, max: 40, maxChars: 1200 });
    expect(TAG_BUDGET_MAX_SEGMENTS).toBe(ANIMA_TAG_BUDGET.max);
    expect(TAG_BUDGET_MAX_CHARS).toBe(ANIMA_TAG_BUDGET.maxChars);
    expect(dialect).toContain('const TAG_COUNT_MIN = ANIMA_TAG_BUDGET.min;');
    expect(dialect).toContain('const TAG_COUNT_MAX = ANIMA_TAG_BUDGET.max;');
    expect(audit).toContain('const MIN_TAGS = ANIMA_TAG_BUDGET.min;');
    expect(audit).toContain('const MAX_TAGS = ANIMA_TAG_BUDGET.max;');
    expect(audit).toContain('const MAX_CHARS = ANIMA_TAG_BUDGET.maxChars;');
    expect(fallback).toContain('const MAX_FALLBACK_TAGS = ANIMA_TAG_BUDGET.max;');
    expect(writer).toContain('${ANIMA_TAG_BUDGET.min}-${ANIMA_TAG_BUDGET.max}');
    expect(repairer).toContain('${ANIMA_TAG_BUDGET.min}-${ANIMA_TAG_BUDGET.max}');
    expect(WRITER_RULES).toContain(`tag 数 ${ANIMA_TAG_BUDGET.min}-${ANIMA_TAG_BUDGET.max}`);
    expect(REPAIRER_PERSONA).toContain(`tag 数 ${ANIMA_TAG_BUDGET.min}-${ANIMA_TAG_BUDGET.max}`);
  });
});
