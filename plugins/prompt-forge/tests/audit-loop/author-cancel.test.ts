import { describe, expect, it, vi } from 'vitest';
import { CallerCancelledError } from '../../src/kernel/llm/cancel.js';
import animaPack from '../../src/packs/anima/pack.js';
import h3Pack from '../../src/packs/h3/pack.js';

describe('pack cancellation boundaries', () => {
  it('propagates cancellation from in-flight Anima intent without starting writer work', async () => {
    const cancelled = new CallerCancelledError('anima intent');
    const runIntent = vi.fn(async () => { throw cancelled; });
    const runAgent = vi.fn(async () => { throw new Error('writer must not run after cancellation'); });

    await expect(animaPack.run({ input: 'a girl under a lantern', rating: 'safe' }, {
      author: { runIntent },
      runAgent,
    })).rejects.toBe(cancelled);
    expect(runIntent).toHaveBeenCalledTimes(1);
    expect(runAgent).not.toHaveBeenCalled();
  });

  it('propagates cancellation from the active H3 directing role without fallback', async () => {
    const cancelled = new CallerCancelledError('script analyst');
    const runAgent = vi.fn(async () => { throw cancelled; });

    await expect(h3Pack.run({ script: 'A person walks through a quiet street.' }, { runAgent })).rejects.toBe(cancelled);
    expect(runAgent).toHaveBeenCalledTimes(1);
  });
});
