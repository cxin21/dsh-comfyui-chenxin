import { describe, expect, it } from 'vitest';

import {
  applyHopEvent,
  canTransition,
  createBoard,
  isComplete,
  type Board,
  type HopState,
} from '../../src/kernel/team/board.js';
import { resolveRunBudget } from '../../src/kernel/team/budget.js';
import { validatePlan, type PackTeamPlan } from '../../src/kernel/team/plan.js';

/**
 * kernel/team/board 契约：
 * 七态状态机是**唯一真相**——合法的转移在表里，非法的直接抛错。
 * 静默修正会掩盖编排 bug，所以宁可炸。
 */

const plan: PackTeamPlan = {
  hops: [
    { hop: 1, role: 'author' },
    { hop: 2, role: 'writer' },
    { hop: 3, role: 'repairer', optional: true, maxRounds: 2 },
  ],
};

const budget = resolveRunBudget({ budgetMs: 180_000, reserveMs: 15_000, hopCapMs: 90_000 }, {});

function fresh(): Board {
  return { ...createBoard(plan, 'r-test', budget), pack: 'anima' };
}

const walk = (board: Board, hop: number, states: HopState[]): Board => {
  let cur = board;
  for (const to of states) cur = applyHopEvent(cur, { hop, to });
  return cur;
};

describe('canTransition', () => {
  it('允许表内的转移', () => {
    expect(canTransition('pending', 'running')).toBe(true);
    expect(canTransition('running', 'produced')).toBe(true);
    expect(canTransition('produced', 'accepted')).toBe(true);
    expect(canTransition('rejected', 'pending')).toBe(true);
  });

  it('拒绝跳过验收：produced 不能直接 done', () => {
    expect(canTransition('produced', 'done')).toBe(false);
  });

  it('终态不再转出', () => {
    expect(canTransition('failed', 'running')).toBe(false);
    expect(canTransition('done', 'accepted')).toBe(false);
  });
});

describe('applyHopEvent', () => {
  it('不改入参，返回新板并推 version', () => {
    const b0 = fresh();
    const b1 = applyHopEvent(b0, { hop: 1, to: 'running' });
    expect(b0.hops[0]?.state).toBe('pending');
    expect(b1.hops[0]?.state).toBe('running');
    expect(b1.version).toBe(b0.version + 1);
  });

  it('非法转移抛错并指出 hop', () => {
    const b = fresh();
    expect(() => applyHopEvent(b, { hop: 1, to: 'accepted' })).toThrow(/hop 1/);
  });

  it('rejected → pending 推进轮次；accepted 清掉旧原因', () => {
    let b = walk(fresh(), 1, ['running', 'produced', 'rejected']);
    b = applyHopEvent(b, { hop: 1, to: 'pending', reason: '重来' });
    expect(b.hops[0]?.round).toBe(2);
    b = walk(b, 1, ['running', 'produced', 'accepted']);
    expect(b.hops[0]?.reason).toBeUndefined();
  });

  it('未知 hop 抛错', () => {
    expect(() => applyHopEvent(fresh(), { hop: 9, to: 'running' })).toThrow(/未知 hop 9/);
  });
});

describe('isComplete', () => {
  it('必需跳全 accepted 且可选跳 parked 时算完', () => {
    let b = fresh();
    b = walk(b, 1, ['running', 'produced', 'accepted']);
    b = walk(b, 2, ['running', 'produced', 'accepted']);
    b = walk(b, 3, ['parked']);
    expect(isComplete(b)).toBe(true);
  });

  it('必需跳还在 pending 时不算完', () => {
    let b = fresh();
    b = walk(b, 1, ['running', 'produced', 'accepted']);
    expect(isComplete(b)).toBe(false);
  });
});

describe('validatePlan', () => {
  it('好计划零错误', () => {
    expect(validatePlan(plan)).toEqual([]);
  });

  it('hop 号重复 / 反向依赖 / 依赖可选跳都被抓出来', () => {
    const bad: PackTeamPlan = {
      hops: [
        { hop: 1, role: 'a', optional: true },
        { hop: 1, role: 'b' },
        { hop: 2, role: 'c', consumes: [3] },
        { hop: 3, role: 'd', consumes: [1] },
      ],
    };
    const errors = validatePlan(bad);
    expect(errors.some((e) => e.includes('重复'))).toBe(true);
    expect(errors.some((e) => e.includes('不自更低'))).toBe(true);
    expect(errors.some((e) => e.includes('可选跳'))).toBe(true);
  });

  it('空跳表被拒', () => {
    expect(validatePlan({ hops: [] })).toHaveLength(1);
  });
});
