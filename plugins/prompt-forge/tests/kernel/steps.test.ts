import { describe, expect, it, vi } from 'vitest';
import { retryParse } from '../../src/kernel/steps/retry-parse.js';
import { fanOut, parallelMap } from '../../src/kernel/steps/parallel.js';

/**
 * kernel/steps 契约（spec §10 P1）：
 * - retryParse：解析失败回喂重试，成功/重试成功/耗尽三条路径都可观测；
 * - parallelMap / fanOut：单项错误隔离 + 顺序保持 + 并发上限。
 *
 * 两条硬判据：steps 模块零依赖（不 import pe-framework / pack），
 * 且 P1 只落积木、不改两个 orchestrator（行为零变更由生产路径零改动保证）。
 */

const parseJson = (raw: string): { ok: boolean } => {
  const v = JSON.parse(raw) as { ok?: boolean };
  if (typeof v.ok !== 'boolean') throw new Error('contract: missing ok');
  return { ok: v.ok };
};

describe('retryParse', () => {
  it('初次解析成功：不调用 fetch，零 advisory，attempts=1', async () => {
    const fetch = vi.fn(async () => '{"ok":true}');
    const out = await retryParse('{"ok":true}', {
      parse: parseJson,
      fetch,
      buildRetryPrompt: (e) => `retry: ${e}`,
    });
    expect(out.ok).toBe(true);
    expect(out.value).toEqual({ ok: true });
    expect(out.attempts).toBe(1);
    expect(out.retries).toBe(0);
    expect(out.advisories).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('初次解析失败 → 回喂错误 → 重试解析成功（advisory parse_failed + parse_retry:ok）', async () => {
    const fetch = vi.fn(async (prompt: string) => {
      expect(prompt).toContain('contract: missing ok');
      return '{"ok":true}';
    });
    const out = await retryParse('{"foo":1}', {
      parse: parseJson,
      fetch,
      buildRetryPrompt: (e) => `上一轮输出违反输出契约：${e}\n重新输出`,
    });
    expect(out.ok).toBe(true);
    expect(out.value).toEqual({ ok: true });
    expect(out.attempts).toBe(2);
    expect(out.retries).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(out.advisories[0]).toMatch(/^parse_failed:/);
    expect(out.advisories).toContain('parse_retry:ok');
    expect(out.error).toBeUndefined();
  });

  it('用尽 maxRetries 后 give-up：ok=false + parse_give_up advisory，不抛', async () => {
    const fetch = vi.fn(async () => 'still-bad');
    const out = await retryParse('bad-0', {
      parse: parseJson,
      fetch,
      buildRetryPrompt: (e) => e,
      maxRetries: 2,
    });
    expect(out.ok).toBe(false);
    expect(out.value).toBeUndefined();
    expect(out.attempts).toBe(3);
    expect(out.retries).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(out.advisories).toContain('parse_give_up');
    expect(out.advisories[0]).toMatch(/^parse_failed:/);
    expect(out.advisories.slice(1, 3).every((a) => a.startsWith('parse_retry_failed:'))).toBe(true);
    expect(out.error).toBeTruthy();
  });

  it('maxRetries=0：只解析一次，不 fetch，不给 parse_retry advisory', async () => {
    const fetch = vi.fn(async () => '{"ok":true}');
    const out = await retryParse('bad', {
      parse: parseJson,
      fetch,
      buildRetryPrompt: (e) => e,
      maxRetries: 0,
    });
    expect(out.ok).toBe(false);
    expect(out.attempts).toBe(1);
    expect(out.retries).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(out.advisories).toEqual([expect.stringMatching(/^parse_failed:/), 'parse_give_up']);
  });

  it('retry fetch 自身抛错：被隔离成 advisory，不冒泡', async () => {
    const out = await retryParse('bad', {
      parse: parseJson,
      fetch: async () => { throw new Error('runner down'); },
      buildRetryPrompt: (e) => e,
    });
    expect(out.ok).toBe(false);
    expect(out.retries).toBe(1);
    expect(out.advisories).toContain('parse_give_up');
    expect(out.advisories.some((a) => a.includes('runner down'))).toBe(true);
  });

  it('parse 成功产物可为任意类型（不强制对象）', async () => {
    const out = await retryParse(' 42 ', {
      parse: (raw) => Number(raw.trim()),
      fetch: async () => '0',
      buildRetryPrompt: (e) => e,
    });
    expect(out.ok).toBe(true);
    expect(out.value).toBe(42);
  });
});

describe('parallelMap / fanOut — 单项错误隔离与顺序', () => {
  const slowDouble = async (n: number): Promise<number> => {
    await new Promise((r) => setTimeout(r, (4 - n) * 5));
    return n * 2;
  };

  it('all-success：results/values 与输入同序，succeeded=count，failed=0', async () => {
    const out = await parallelMap([1, 2, 3], slowDouble);
    expect(out.results).toEqual([
      { ok: true, value: 2 },
      { ok: true, value: 4 },
      { ok: true, value: 6 },
    ]);
    expect(out.values).toEqual([2, 4, 6]);
    expect(out.succeeded).toBe(3);
    expect(out.failed).toBe(0);
  });

  it('partial-failure-isolation：一项抛错不影响其余项，错误留在原位', async () => {
    const out = await parallelMap([1, 2, 3], async (n) => {
      if (n === 2) throw new Error('boom');
      return slowDouble(n);
    });
    expect(out.results[0]).toEqual({ ok: true, value: 2 });
    expect(out.results[1]).toEqual({ ok: false, error: 'boom' });
    expect(out.results[2]).toEqual({ ok: true, value: 6 });
    expect(out.values).toEqual([2, 6]);
    expect(out.succeeded).toBe(2);
    expect(out.failed).toBe(1);
  });

  it('order-preservation：异步完成顺序与输入顺序相反，结果仍按输入排', async () => {
    const out = await fanOut([1, 2, 3, 4], slowDouble);
    expect(out.values).toEqual([2, 4, 6, 8]);
    expect(out.results.map((r) => (r.ok ? r.value : null))).toEqual([2, 4, 6, 8]);
  });

  it('concurrency=1 串行执行：fn 调用无重叠', async () => {
    let active = 0;
    let peak = 0;
    const out = await parallelMap([1, 2, 3, 4], async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      return n;
    }, { concurrency: 1 });
    expect(peak).toBe(1);
    expect(out.values).toEqual([1, 2, 3, 4]);
  });

  it('concurrency=2 限制在途数但不丢项', async () => {
    let active = 0;
    let peak = 0;
    const out = await fanOut([1, 2, 3, 4, 5], async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 3));
      active--;
      return n;
    }, { concurrency: 2 });
    expect(peak).toBe(2);
    expect(out.values).toEqual([1, 2, 3, 4, 5]);
  });

  it('空输入：results/values 皆空，计数为 0', async () => {
    const out = await parallelMap([], async (n: number) => n);
    expect(out.results).toEqual([]);
    expect(out.values).toEqual([]);
    expect(out.succeeded).toBe(0);
    expect(out.failed).toBe(0);
  });

  it('fn 抛非 Error：error 字段仍为字符串', async () => {
    const out = await parallelMap([1], () => { throw 'string-boom'; });
    expect(out.failed).toBe(1);
    expect(out.results[0]).toEqual({ ok: false, error: 'string-boom' });
  });

  it('errorSlice 截断错误文本', async () => {
    const out = await parallelMap([1], () => { throw new Error('x'.repeat(500)); }, { errorSlice: 10 });
    expect(out.results[0]).toEqual({ ok: false, error: 'x'.repeat(10) });
  });
});
