import { describe, expect, it } from 'vitest';

import {
  DEFAULT_HOP_CAP_MS,
  DEFAULT_RESERVE_MS,
  DEFAULT_RUN_BUDGET_MS,
  hopDeadlineMs,
  remainingUsableMs,
  resolveRunBudget,
  shouldRetry,
} from '../../src/kernel/team/budget.js';

/**
 * kernel/team/budget 契约：
 * 预算由宿主按数据说，不由成员自报。三条硬判据——
 * 1) hopCap 不得超过 total - reserve（跳预算不可能比整轮预算大）；
 * 2) 超时失败**永不重试**（重试只会再撞同一堵墙，把浪费翻倍）；
 * 3) 快速失败只有在「消耗远小于剩余」时才允许重试。
 */
describe('resolveRunBudget', () => {
  it('缺省值固定且 hopCap 已被钳到 total-reserve', () => {
    const b = resolveRunBudget({}, {});
    expect(b.totalMs).toBe(DEFAULT_RUN_BUDGET_MS);
    expect(b.reserveMs).toBe(DEFAULT_RESERVE_MS);
    expect(b.hopCapMs).toBe(DEFAULT_HOP_CAP_MS);
    expect(b.hopCapMs).toBeLessThanOrEqual(b.totalMs - b.reserveMs);
  });

  it('显式 totalMs 更小时 hopCap 跟着收敛', () => {
    const b = resolveRunBudget({ budgetMs: 60_000, reserveMs: 10_000 }, {});
    expect(b.hopCapMs).toBe(50_000);
  });

  it('环境变量可覆盖，非法值忽略', () => {
    const b = resolveRunBudget({}, { PM_RUN_BUDGET_MS: '240000' });
    expect(b.totalMs).toBe(240_000);
    const bad = resolveRunBudget({}, { PM_RUN_BUDGET_MS: 'abc' });
    expect(bad.totalMs).toBe(DEFAULT_RUN_BUDGET_MS);
  });

  it('reserve 不得吃掉全部预算', () => {
    const b = resolveRunBudget({ budgetMs: 20_000, reserveMs: 90_000 }, {});
    expect(b.reserveMs).toBeLessThan(b.totalMs);
    expect(b.hopCapMs).toBeGreaterThan(0);
  });
});

describe('hopDeadlineMs', () => {
  it('取 hopCap 与剩余可用预算的较小值', () => {
    const b = resolveRunBudget({ budgetMs: 180_000, reserveMs: 15_000, hopCapMs: 90_000 }, {});
    expect(hopDeadlineMs(b, 0)).toBe(90_000);
    expect(hopDeadlineMs(b, 100_000)).toBe(65_000);
  });

  it('预算耗尽时返回 0（调用方据此不再起 hop）', () => {
    const b = resolveRunBudget({ budgetMs: 100_000, reserveMs: 20_000 }, {});
    expect(remainingUsableMs(b, 80_000)).toBe(0);
    expect(hopDeadlineMs(b, 80_000)).toBe(0);
  });
});

describe('shouldRetry', () => {
  const b = resolveRunBudget({ budgetMs: 180_000, reserveMs: 15_000, hopCapMs: 90_000 }, {});

  it('超时失败一律不重试', () => {
    expect(shouldRetry({ kind: 'timeout', ms: 1000 }, b, 0)).toBe(false);
  });

  it('快速失败且消耗很小 → 允许重试', () => {
    expect(shouldRetry({ kind: 'fast', ms: 5_000 }, b, 0)).toBe(true);
  });

  it('快速失败但已烧掉大半预算 → 不重试', () => {
    expect(shouldRetry({ kind: 'fast', ms: 60_000 }, b, 0)).toBe(false);
  });

  it('剩余预算不够两次尝试时也不重试', () => {
    expect(shouldRetry({ kind: 'fast', ms: 5_000 }, b, 150_000)).toBe(false);
  });
});
