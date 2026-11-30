/**
 * Shared envelope contract: pack-provided design notes remain observable without
 * coupling tool tests to an Anima-owned projection helper.
 */
import { describe, expect, it } from 'vitest';
import { assembleEnvelope } from '../../src/kernel/envelope/index.js';
import type { StageResult } from '../../src/kernel/stage/types.js';

function stage(): StageResult {
  return {
    ok: true,
    target: 'anima',
    result: { positive: 'cinematic portrait', negative: 'lowres' },
    advisories: [],
    gates: [],
  } as unknown as StageResult;
}

describe('shared author envelope design-note projection', () => {
  it('preserves the pack-provided notes in observability', () => {
    const notes = ['Subject: one character', 'Scene: rain at night'];
    const envelope = JSON.parse(
      assembleEnvelope(stage(), [], { designNotes: notes }, { generation_id: 'gen_design_notes' }),
    ) as Record<string, unknown>;

    expect(envelope.ok).toBe(true);
    expect(envelope.observability).toMatchObject({ designNotes: notes });
    expect(envelope.generation_id).toBe('gen_design_notes');
  });
});
