import { describe, expect, it, vi } from 'vitest';
import { midjourneyPack } from './pack.js';
import { auditMidjourney } from './audit/index.js';
import { compileMidjourney } from './dialect/index.js';

describe('midjourney pack', () => {
  it('compiles the supported structured flag subset deterministically', () => {
    const compiled = compileMidjourney({
      prompt: '  quiet   greenhouse\nat dawn ',
      options: { aspectRatio: '16:9', chaos: 4, stylize: 125, quality: 1, seed: 7, raw: true, negative: 'text' },
    });
    expect(compiled.text).toBe('quiet greenhouse at dawn --ar 16:9 --chaos 4 --stylize 125 --quality 1 --seed 7 --raw --no text');
  });

  it('rejects unsupported structured options and audits unverified inline flags', () => {
    expect(() => compileMidjourney({ prompt: 'test', options: { version: 'v7' } as never })).toThrow('unsupported Midjourney option');
    const gates = auditMidjourney({ prompt: 'portrait --v 7', text: 'portrait --v 7', options: {} });
    expect(gates.some((gate) => gate.rule === 'unverified_inline_flag')).toBe(true);
    const conflict = auditMidjourney({ prompt: 'portrait --aspect 2:3', text: 'portrait --aspect 2:3 --ar 16:9', options: { aspectRatio: '16:9' } });
    expect(conflict.some((gate) => gate.rule === 'duplicate_inline_flag')).toBe(true);
  });

  it('checks its owned dialect, writer, capabilities, and authored knowledge', () => {
    expect(() => midjourneyPack.assertReady?.()).not.toThrow();
  });

  it('fails truthfully without a role runner and runs writer → compile → audit with one', async () => {
    const unavailable = await midjourneyPack.run({ input: 'A quiet greenhouse at dawn' }, {});
    expect(unavailable.ok).toBe(false);
    expect(unavailable.gates[0]?.rule).toBe('agent_runner_unavailable');

    const runAgent = vi.fn(async (roleId: string) => {
      expect(roleId).toBe('writer');
      return JSON.stringify({ prompt: 'A quiet greenhouse at dawn, dew on glass, soft morning light' });
    });
    const outcome = await midjourneyPack.run({ input: 'A quiet greenhouse at dawn', options: { aspectRatio: '3:2' } }, { runAgent });
    expect(outcome.ok).toBe(true);
    expect(outcome.result.text).toContain('--ar 3:2');
    expect(outcome.result.authoring).toBe('prompt-text-only');
    expect(runAgent).toHaveBeenCalledOnce();
    expect(outcome.advisories.some((item) => item.includes('no Midjourney account'))).toBe(true);
  });

  it('rejects invalid options before invoking a model role', async () => {
    const runAgent = vi.fn(async () => 'should not run');
    const outcome = await midjourneyPack.run({ input: 'an image', options: { stylize: -1 } }, { runAgent });
    expect(outcome.ok).toBe(false);
    expect(outcome.gates[0]?.rule).toBe('invalid_options');
    expect(runAgent).not.toHaveBeenCalled();
  });
});
