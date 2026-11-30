import { describe, expect, it } from 'vitest';
import {
  buildCaptainPrompt,
  resolveCaptainPlan,
  shouldRunCaptain,
  type CaptainContext,
} from '../../../src/kernel/captain/resolve.js';

const CTX: CaptainContext = {
  input: 'a cinematic rooftop scene at dusk with lanterns',
  rating: 'safe',
  judgeMode: 'fast',
  form: 'semantic',
  missingCount: 0,
};

const PLAN = {
  enrich: { depth: 'full' },
  draft: { strategy: 'single' },
  repair: { strategy: 'local', maxRounds: 2 },
  auditor: { mode: 'fast' },
};

describe('shouldRunCaptain（spec §6 触发条件：auto 下简单请求零新增段）', () => {
  it('off 恒 false；on 恒 true', () => {
    expect(shouldRunCaptain(CTX, 'off')).toBe(false);
    expect(shouldRunCaptain(CTX, 'on')).toBe(true);
  });
  it('auto：短+safe+fast+无缺失 → 不触发', () => {
    expect(shouldRunCaptain(CTX, 'auto')).toBe(false);
  });
  it('auto：任一命中触发（长意图 / 非 safe / strict / 有缺失）', () => {
    expect(shouldRunCaptain({ ...CTX, input: 'x'.repeat(121) }, 'auto')).toBe(true);
    expect(shouldRunCaptain({ ...CTX, rating: 'sensitive' }, 'auto')).toBe(true);
    expect(shouldRunCaptain({ ...CTX, judgeMode: 'strict' }, 'auto')).toBe(true);
    expect(shouldRunCaptain({ ...CTX, missingCount: 2 }, 'auto')).toBe(true);
  });
});

describe('buildCaptainPrompt（persona 契约）', () => {
  it('含意图截断 / 分级 / judge 声明 / output_contract', () => {
    const p = buildCaptainPrompt({ ...CTX, judgeModeExplicit: 'off', judgeMode: 'off' });
    expect(p).toContain(CTX.input);
    expect(p).toContain('safe');
    expect(p).toContain('judge_mode=off（锁定');
    expect(p).toContain('output_contract');
  });
  it('未声明 judge_mode 提示生效档', () => {
    const p = buildCaptainPrompt(CTX);
    expect(p).toContain('生效档 fast');
  });
});

describe('resolveCaptainPlan（解析 + 一次重问 + fallback 兜底）', () => {
  it('runner 缺失 → fallback（no_runner）', async () => {
    const r = await resolveCaptainPlan(undefined, CTX);
    expect(r).toEqual({ plan: null, source: 'fallback', reason: 'captain_unavailable:no_runner' });
  });

  it('合法 JSON（含 fence/尾随文字）→ source=llm', async () => {
    const r = await resolveCaptainPlan(async () => `好的，这是计划：\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\`\n说明文字`, CTX);
    expect(r.source).toBe('llm');
    expect(r.plan).toEqual(PLAN);
  });

  it('垃圾输出 → 重问一次 → 仍垃圾 → fallback（captain_plan_invalid）', async () => {
    let calls = 0;
    const r = await resolveCaptainPlan(
      async () => {
        calls++;
        return calls === 1 ? '完全是散文' : '还是散文';
      },
      CTX,
    );
    expect(calls).toBe(2);
    expect(r.plan).toBeNull();
    expect(r.reason).toContain('captain_plan_invalid');
  });

  it('非法计划（白名单外字段）→ 重问带错误 → 修复后 source=llm', async () => {
    let calls = 0;
    const r = await resolveCaptainPlan(
      async () => {
        calls++;
        return calls === 1
          ? JSON.stringify({ ...PLAN, rogue: true })
          : JSON.stringify(PLAN);
      },
      CTX,
    );
    expect(calls).toBe(2);
    expect(r.source).toBe('llm');
    expect(r.plan).toEqual(PLAN);
  });

  it('runner 抛错 → 直接 fallback（不重问，引擎层已重试）', async () => {
    let calls = 0;
    const r = await resolveCaptainPlan(
      async () => {
        calls++;
        throw new Error('transport down');
      },
      CTX,
    );
    expect(calls).toBe(1);
    expect(r.plan).toBeNull();
    expect(r.reason).toContain('captain_unavailable');
    expect(r.reason).toContain('transport down');
  });

  it('重问轮 runner 抛错 → fallback（captain_unavailable）', async () => {
    let calls = 0;
    const r = await resolveCaptainPlan(
      async () => {
        calls++;
        if (calls === 1) return '散文';
        throw new Error('boom');
      },
      CTX,
    );
    expect(calls).toBe(2);
    expect(r.plan).toBeNull();
    expect(r.reason).toContain('captain_unavailable');
  });

  it('非法审计档被校验拦下 → 重问 → 修复', async () => {
    let calls = 0;
    const r = await resolveCaptainPlan(
      async () => {
        calls++;
        return calls === 1
          ? JSON.stringify({ ...PLAN, auditor: { mode: 'off' } })
          : JSON.stringify(PLAN);
      },
      CTX,
    );
    expect(r.source).toBe('llm');
    expect(calls).toBe(2);
  });
});
