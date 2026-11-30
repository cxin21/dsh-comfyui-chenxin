import { describe, expect, it } from 'vitest';
import {
  fallbackPlan,
  planDeferredAdvisories,
  validateCaptainPlan,
  type CaptainPlanV1,
} from '../../../src/kernel/captain/plan.js';

const VALID: CaptainPlanV1 = {
  enrich: { depth: 'full' },
  draft: { strategy: 'single' },
  repair: { strategy: 'local', maxRounds: 2 },
  auditor: { mode: 'fast' },
};

describe('fallbackPlan（不劣于现状：逐字段=现状行为）', () => {
  it('生效档 fast → auditor.mode=fast，其余全默认', () => {
    expect(fallbackPlan({ judgeMode: 'fast' })).toEqual(VALID);
  });
  it('生效档 off/strict → auditor.mode 跟随', () => {
    expect(fallbackPlan({ judgeMode: 'off' }).auditor).toEqual({ mode: 'off' });
    expect(fallbackPlan({ judgeMode: 'strict' }).auditor).toEqual({ mode: 'strict' });
  });
});

describe('validateCaptainPlan（白名单 + 不变式）', () => {
  it('合法计划放行且逐字段保留', () => {
    const v = validateCaptainPlan(
      { enrich: { depth: 'lean' }, draft: { strategy: 'single' }, repair: { strategy: 'local', maxRounds: 3 }, auditor: { mode: 'strict' } },
      { judgeMode: 'fast' },
    );
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.plan.enrich.depth).toBe('lean');
      expect(v.plan.repair.maxRounds).toBe(3);
      expect(v.plan.auditor.mode).toBe('strict');
    }
  });

  it('顶层非对象 / 未知字段 / 段内未知字段拒收', () => {
    expect(validateCaptainPlan('nope', { judgeMode: 'fast' }).ok).toBe(false);
    const v = validateCaptainPlan({ ...VALID, rogue: 1 }, { judgeMode: 'fast' });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors.join()).toContain('未知字段:rogue');
    const v2 = validateCaptainPlan({ enrich: { depth: 'full', extra: 1 } }, { judgeMode: 'fast' });
    expect(v2.ok).toBe(false);
    if (!v2.ok) expect(v2.errors.join()).toContain('enrich 未知字段:extra');
  });

  it('枚举非法拒收', () => {
    expect(validateCaptainPlan({ enrich: { depth: 'mega' } }, { judgeMode: 'fast' }).ok).toBe(false);
    expect(validateCaptainPlan({ repair: { maxRounds: 5 } }, { judgeMode: 'fast' }).ok).toBe(false);
    expect(validateCaptainPlan({ repair: { maxRounds: 1.5 } }, { judgeMode: 'fast' }).ok).toBe(false);
    expect(validateCaptainPlan({ auditor: { mode: 'paranoid' } }, { judgeMode: 'fast' }).ok).toBe(false);
  });

  it('不变式 1：显式 off/strict 锁死；显式 fast 只可升 strict', () => {
    // 显式 off → captain 不得改档
    const off = validateCaptainPlan({ auditor: { mode: 'strict' } }, { judgeModeExplicit: 'off', judgeMode: 'off' });
    expect(off.ok).toBe(false);
    // 显式 strict → 锁死
    const strict = validateCaptainPlan({ auditor: { mode: 'fast' } }, { judgeModeExplicit: 'strict', judgeMode: 'strict' });
    expect(strict.ok).toBe(false);
    // 显式 fast → 可升 strict、不可降 off
    expect(validateCaptainPlan({ auditor: { mode: 'strict' } }, { judgeModeExplicit: 'fast', judgeMode: 'fast' }).ok).toBe(true);
    const down = validateCaptainPlan({ auditor: { mode: 'off' } }, { judgeModeExplicit: 'fast', judgeMode: 'fast' });
    expect(down.ok).toBe(false);
    if (!down.ok) expect(down.errors.join()).toContain('禁止降档');
  });

  it('不变式 1：未声明 judge_mode 时生效档 fast，不得降 off；可升 strict', () => {
    expect(validateCaptainPlan({ auditor: { mode: 'off' } }, { judgeMode: 'fast' }).ok).toBe(false);
    expect(validateCaptainPlan({ auditor: { mode: 'strict' } }, { judgeMode: 'fast' }).ok).toBe(true);
  });

  it('不变式 2：dual 必须有评审员', () => {
    const v = validateCaptainPlan(
      { draft: { strategy: 'dual' }, auditor: { mode: 'off' } },
      { judgeModeExplicit: 'off', judgeMode: 'off' },
    );
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors.join()).toContain('掷硬币');
  });

  it('缺省字段全兜底（船长只报部分计划 → 全默认）', () => {
    const v = validateCaptainPlan({}, { judgeMode: 'fast' });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.plan).toEqual(VALID);
  });
});

describe('planDeferredAdvisories（M1 执行面降级可观测）', () => {
  it('M1 旋钮零 advisory', () => {
    expect(planDeferredAdvisories(VALID)).toEqual([]);
  });
  it('dual / rewrite / escalate 各一条 deferred advisory', () => {
    const out = planDeferredAdvisories({
      enrich: { depth: 'full' },
      draft: { strategy: 'dual' },
      repair: { strategy: 'rewrite', maxRounds: 2 },
      auditor: { mode: 'fast' },
    });
    expect(out).toHaveLength(2);
    expect(out.join()).toContain('draft.dual');
    expect(out.join()).toContain('repair.rewrite');
    const out2 = planDeferredAdvisories({
      ...VALID,
      repair: { strategy: 'escalate', maxRounds: 1 },
    });
    expect(out2.join()).toContain('repair.escalate');
  });
});
