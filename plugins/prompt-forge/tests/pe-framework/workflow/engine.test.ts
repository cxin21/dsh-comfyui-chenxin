import { describe, expect, it, afterEach } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { WorkflowEngine, resetTeammateNameSeqForTest } from '../../../src/kernel/workflow/engine.js';
import {
  beginWorkflowScope,
  endWorkflowScope,
  isInsideWorkflow,
  isNestedWorkflowCall,
} from '../../../src/kernel/workflow/guard.js';
import { clearWorkflowEngine, getWorkflowEngine, setWorkflowEngine } from '../../../src/kernel/workflow/registry.js';
import type { RoleToolGuard } from '../../../src/kernel/grants/enforce.js';
import type { RoleGrants } from '../../../src/kernel/grants/types.js';

/**
 * LLM 工作流引擎（2026-11-22；2026-11-24 team-only 改造）的执行纪律契约：
 *   1. 执行器解析（team-only：subagent-v2 唯一路径；direct/subagent 不再进入选择链，
 *      PM_TRANSPORT env 已无效果；teammate name = pm-<role>）；
 *   2. 失败分类（transport_unavailable / llm_failed / cancelled）；
 *   3. 重试（取消不重试）；
 *   4. 逐节点 trace（id / role / executor / ok / ms / attempts / error）。
 *
 * 引擎不吞控制流：控制流（修复轮、审计门）仍归编排器；这里只验节点的执行语义。
 */

type FakeCtx = {
  llm?: { stream(options: unknown): AsyncIterable<unknown> };
  subagents?: {
    start?: (provider: string, req: unknown) => Promise<{ result: Promise<unknown>; dispose(): void }>;
    startActivation?: (spec: unknown) => Promise<{ result: Promise<unknown>; dispose(): Promise<void> }>;
  };
  agent?: unknown;
};

function teamCtx(text = 'team-output'): FakeCtx {
  const calls: Array<Record<string, unknown>> = [];
  return {
    agent: { id: 'parent-1' },
    subagents: {
      startActivation: async (spec: unknown) => {
        calls.push(spec as Record<string, unknown>);
        return {
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text }],
          }),
          dispose: async () => {},
        };
      },
    },
    __calls: calls,
  } as FakeCtx;
}

/** startActivation 抛错的 team ctx（模拟 runner 失败，用于 llm_failed / cancelled 分类） */
function teamFailCtx(err: Error): FakeCtx {
  let attempts = 0;
  return {
    agent: { id: 'parent-1' },
    subagents: {
      startActivation: async () => {
        attempts += 1;
        void attempts;
        throw err;
      },
    },
  } as FakeCtx;
}

function asContext(ctx: FakeCtx): Context {
  return ctx as unknown as Context;
}

const originalTransport = process.env.PM_TRANSPORT;

afterEach(() => {
  if (originalTransport === undefined) delete process.env.PM_TRANSPORT;
  else process.env.PM_TRANSPORT = originalTransport;
});

describe('WorkflowEngine', () => {
  it('team 路径：角色节点经 subagent-v2 返回文本，trace 记录 executor=subagent-v2，teammate name=pm-<role>', async () => {
    const engine = new WorkflowEngine({
      ctx: asContext(teamCtx('hello-from-team')),
      parent: { id: 'parent-1' },
    });

    expect(engine.hasExecutor()).toBe(true);
    const text = await engine.runRole({ id: 'intent', role: 'intent' }, 'TASK');
    expect(text).toBe('hello-from-team');

    const snapshot = engine.snapshot();
    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]).toMatchObject({ id: 'intent', role: 'intent', executor: 'subagent-v2', ok: true, attempts: 1 });
    expect(snapshot.totalMs).toBeGreaterThanOrEqual(0);
  });

  it('seam 不可用（无 startActivation / 无 parent）：hasExecutor=false，transport_unavailable 文案指向 team', async () => {
    const engine = new WorkflowEngine({ ctx: asContext({}) });

    expect(engine.hasExecutor()).toBe(false);
    await expect(engine.runRole({ id: 'intent', role: 'intent' }, 'TASK')).rejects.toThrow(/team（subagent-v2）transport 不可用/);

    const outcome = engine.snapshot().nodes[0];
    expect(outcome.ok).toBe(false);
    expect(outcome.executor).toBe('none');
    expect(outcome.error?.code).toBe('transport_unavailable');
  });

  it('fails closed when roleToolGuard has no grantsFor resolver', async () => {
    const guard = { register: () => {}, unregister: () => {} } as unknown as RoleToolGuard;
    const engine = new WorkflowEngine({
      ctx: asContext(teamCtx()),
      parent: { id: 'parent-1' },
      roleToolGuard: guard,
    });

    await expect(engine.runRole({ id: 'writer', role: 'writer' }, 'TASK')).rejects.toThrow(
      /role_grants_resolver_required/,
    );
    expect(engine.snapshot().nodes).toHaveLength(0);
  });

  it('fails closed when roleToolGuard cannot resolve the requested role', async () => {
    const guard = { register: () => {}, unregister: () => {} } as unknown as RoleToolGuard;
    const engine = new WorkflowEngine({
      ctx: asContext(teamCtx()),
      parent: { id: 'parent-1' },
      roleToolGuard: guard,
      grantsFor: () => undefined,
    });

    await expect(engine.runRole({ id: 'writer', role: 'writer' }, 'TASK')).rejects.toThrow(
      /role_grant_missing/,
    );
    expect(engine.snapshot().nodes).toHaveLength(0);
  });

  it('fails closed when a role declares skills but skillContentFor is missing', async () => {
    const guard = { register: () => {}, unregister: () => {} } as unknown as RoleToolGuard;
    const grants: RoleGrants = {
      pack: 'anima',
      role: 'writer',
      tools: new Set(),
      skills: [
        {
          kind: 'pack-skill',
          ref: 'agents/writer/skill/rules.ts',
          inject: 'always',
          resolved: 'agents/writer/skill/rules.ts',
        },
      ],
      trace: [],
    };
    const engine = new WorkflowEngine({
      ctx: asContext(teamCtx()),
      parent: { id: 'parent-1' },
      roleToolGuard: guard,
      grantsFor: () => grants,
    });

    await expect(engine.runRole({ id: 'writer', role: 'writer' }, 'TASK')).rejects.toThrow(
      /role_skill_content_resolver_required/,
    );
    expect(engine.snapshot().nodes).toHaveLength(0);
  });

  it.each([
    {
      failure: 'transport_unavailable',
      error: Object.assign(new Error('transport missing'), { code: 'transport_unavailable' }),
      expectedCode: 'transport_unavailable',
      expectedAttempts: 1,
    },
    {
      failure: 'llm_failed',
      error: new Error('runner failed'),
      expectedCode: 'llm_failed',
      expectedAttempts: 3,
    },
    {
      failure: 'parse_failed',
      error: Object.assign(new Error('invalid JSON'), { code: 'parse_failed' }),
      expectedCode: 'llm_failed',
      expectedAttempts: 3,
    },
    {
      failure: 'unknown',
      error: Object.assign(new Error('unknown boundary failure'), { code: 'unknown' }),
      expectedCode: 'llm_failed',
      expectedAttempts: 3,
    },
    {
      failure: 'cancelled',
      error: new Error('aborted by caller'),
      expectedCode: 'cancelled',
      expectedAttempts: 1,
    },
  ])('$failure classification and §13 retry behavior', async ({ failure, error, expectedCode, expectedAttempts }) => {
    const controller = new AbortController();
    if (failure === 'cancelled') controller.abort();
    const engine = new WorkflowEngine({
      ctx: asContext(teamFailCtx(error)),
      parent: { id: 'parent-1' },
      signal: controller.signal,
    });

    await expect(engine.runRole({ id: 'intent', role: 'intent', maxAttempts: 2 }, 'TASK')).rejects.toThrow();
    const outcome = engine.snapshot().nodes[0];
    expect(outcome.error?.code).toBe(expectedCode);
    expect(outcome.attempts).toBe(expectedAttempts);
  });

  it('PM_TRANSPORT env 已无效果：不设置也走 team', async () => {
    delete process.env.PM_TRANSPORT;
    const engine = new WorkflowEngine({
      ctx: asContext(teamCtx('team-role-output')),
      parent: { id: 'parent-1' },
    });

    const text = await engine.runRole({ id: 'writer', role: 'writer' }, 'TASK');
    expect(text).toBe('team-role-output');
    expect(engine.snapshot().nodes[0].executor).toBe('subagent-v2');
  });

  it('节点级 prefer 不再改变选择：executor=direct 的节点恒走 subagent-v2（team-only）', async () => {
    const engine = new WorkflowEngine({
      ctx: asContext(teamCtx('team-critic')),
      parent: { id: 'parent-1' },
    });

    const text = await engine.runRole({ id: 'critic', role: 'critic', executor: 'direct' }, 'TASK');
    expect(text).toBe('team-critic');
    expect(engine.snapshot().nodes[0].executor).toBe('subagent-v2');
  });

  it('teammate name 传递：startActivation spec.name = pm-<role>（DSH 面板可见）', async () => {
    resetTeammateNameSeqForTest();
    const calls: Array<Record<string, unknown>> = [];
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async (spec: unknown) => {
          calls.push(spec as Record<string, unknown>);
          return {
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
            dispose: async () => {},
          };
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' } });

    await engine.runRole({ id: 'writer', role: 'writer' }, 'TASK');
    await engine.runRole({ id: 'audit-x', role: '质量审计员' }, 'TASK');
    expect(calls[0].name).toBe('pm-writer');
    expect(String(calls[1].name)).toMatch(/^pm-/);
  });

  it('同角色多次激活名字唯一（#41：host 拒绝重复 teammate 名）', async () => {
    resetTeammateNameSeqForTest();
    const calls: Array<Record<string, unknown>> = [];
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async (spec: unknown) => {
          calls.push(spec as Record<string, unknown>);
          return {
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
            dispose: async () => {},
          };
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' } });

    await engine.runRole({ id: 'audit-1', role: 'auditor' }, 'TASK-1');
    await engine.runRole({ id: 'audit-2', role: 'auditor' }, 'TASK-2');
    await engine.runRole({ id: 'audit-3', role: 'auditor' }, 'TASK-3');

    const names = calls.map((c) => c.name);
    expect(names[0]).toBe('pm-auditor');
    expect(names[1]).toBe('pm-auditor-2');
    expect(names[2]).toBe('pm-auditor-3');
    expect(new Set(names).size).toBe(3);
  });

  it('撞名自愈：already used 错误换名重试，不计 attempts（#41 后半：插件重载重置计数但 host 注册表不重置）', async () => {
    resetTeammateNameSeqForTest();
    const calls: Array<Record<string, unknown>> = [];
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async (spec: unknown) => {
          const specRec = spec as Record<string, unknown>;
          calls.push(specRec);
          // 模拟历史子代理占用 pm-writer（本模块计数器看不到它）
          if (specRec.name === 'pm-writer') {
            throw new Error('agent name "pm-writer" is already used by another subagent you created; choose another name');
          }
          return {
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
            dispose: async () => {},
          };
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' } });

    const out = await engine.runRole({ id: 'writer', role: 'writer' }, 'TASK');

    expect(out).toBe('ok');
    const outcome = engine.snapshot().nodes[0];
    expect(outcome.ok).toBe(true);
    expect(outcome.attempts).toBe(1);
    expect(calls.map((c) => c.name)).toEqual(['pm-writer', 'pm-writer-2']);
  });

  it('撞名自愈：host 已占用到 -21 时不再被固定 20 次上限截断（#53）', async () => {
    resetTeammateNameSeqForTest();
    const calls: Array<Record<string, unknown>> = [];
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async (spec: unknown) => {
          const specRec = spec as Record<string, unknown>;
          calls.push(specRec);
          // 模拟 host 注册表已占用 pm-shot-repairer 到 -21（模块计数从 1 起，看不到历史）
          const usedUpTo = (name: string): boolean => {
            if (!name.startsWith('pm-shot-repairer')) return false;
            if (name === 'pm-shot-repairer') return true;
            const n = Number(name.match(/-(\d+)$/)?.[1] ?? 1);
            return n <= 21;
          };
          if (usedUpTo(String(specRec.name))) {
            throw new Error(`agent name "${String(specRec.name)}" is already used by another subagent you created; choose another name`);
          }
          return {
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
            dispose: async () => {},
          };
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' } });

    const out = await engine.runRole({ id: 'repair', role: 'shot-repairer' }, 'TASK');

    expect(out).toBe('ok');
    const outcome = engine.snapshot().nodes[0];
    expect(outcome.ok).toBe(true);
    expect(outcome.attempts).toBe(1);
    // host 已占用到 -21：模块计数逐个 +1，第 22 次拿到未占用名；旧固定 20 上限会在 -21 处截断
    // 关键断言：能越过 -21 收敛、attempts 仍为 1（改名不烧 llm 重试预算）
    expect(calls.length).toBe(22);
    expect(calls[calls.length - 1].name).toBe('pm-shot-repairer-22');
  });

  it('llm_failed 缺省重试一次（#42：子代理抖动不再直接击穿审计/修复）', async () => {
    resetTeammateNameSeqForTest();
    let n = 0;
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async () => {
          n += 1;
          if (n === 1) throw new Error('SubagentV2Runner 子代理未完成：stopReason=error');
          return {
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
            dispose: async () => {},
          };
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' } });

    await expect(engine.runRole({ id: 'auditor', role: 'auditor' }, 'TASK')).resolves.toBe('ok');
    expect(engine.snapshot().nodes[0].attempts).toBe(2);
  });

  it('显式 maxAttempts=0 时不追加 llm 重试（尊重调用方预算）', async () => {
    resetTeammateNameSeqForTest();
    let n = 0;
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async () => {
          n += 1;
          throw new Error('SubagentV2Runner 子代理未完成：stopReason=error');
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' } });

    await expect(engine.runRole({ id: 'auditor', role: 'auditor', maxAttempts: 0 }, 'TASK')).rejects.toThrow(/stopReason=error/);
    expect(n).toBe(1);
  });

  // ---------- 2026-12-01 不变式测试（I3 重试携带诊断 / I5 全局预算封顶） ----------

  it('I3 重试携带诊断：第二次激活的 prompt 含上一轮失败 code+message，不再盲重掷', async () => {
    resetTeammateNameSeqForTest();
    const prompts: string[] = [];
    let n = 0;
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async (spec: unknown) => {
          n += 1;
          prompts.push((spec as { prompt: Array<{ text: string }> }).prompt[0].text);
          if (n === 1) throw new Error('SubagentV2Runner 子代理未完成：stopReason=error');
          return {
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
            dispose: async () => {},
          };
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' } });

    await expect(engine.runRole({ id: 'auditor', role: 'auditor' }, 'BASE-TASK')).resolves.toBe('ok');
    expect(n).toBe(2);
    // 首轮无诊断
    expect(prompts[0]).toBe('BASE-TASK');
    // 第二轮带诊断：失败 code + message 前缀回喂，且原任务文本保留在头部
    expect(prompts[1]).toContain('BASE-TASK');
    expect(prompts[1]).toContain('【重试诊断（引擎）】');
    expect(prompts[1]).toContain('llm_failed');
    expect(prompts[1]).toContain('stopReason=error');
    expect(prompts[1].indexOf('BASE-TASK')).toBeLessThan(prompts[1].indexOf('【重试诊断（引擎）】'));
  });

  it('I5 deadline 到点即停：不再启动新尝试，错误归类 budget_exhausted', async () => {
    resetTeammateNameSeqForTest();
    let n = 0;
    const ctx: FakeCtx = {
      agent: { id: 'parent-1' },
      subagents: {
        startActivation: async () => {
          n += 1;
          throw new Error('SubagentV2Runner 子代理未完成：stopReason=error');
        },
      },
    } as FakeCtx;
    const engine = new WorkflowEngine({ ctx: asContext(ctx), parent: { id: 'parent-1' }, deadlineAt: Date.now() - 1 });

    await expect(engine.runRole({ id: 'auditor', role: 'auditor' }, 'TASK')).rejects.toThrow(/budget_exhausted|预算|budget/);
    expect(n).toBe(0); // deadline 已过 → 一次都不启动
    const node = engine.snapshot().nodes[0];
    expect(node.ok).toBe(false);
  });
});

describe('工作流守卫与注册表', () => {
  it('作用域在 begin/end 之间有效，结束后清除', () => {
    const ctx = {};
    expect(isInsideWorkflow(ctx)).toBe(false);
    beginWorkflowScope(ctx, 'agent-a');
    expect(isInsideWorkflow(ctx)).toBe(true);
    endWorkflowScope(ctx);
    expect(isInsideWorkflow(ctx)).toBe(false);
  });

  it('嵌套判据按调用者身份：teammate（另一个 agent）被拒，同一 agent 的并发顶层调用放行', () => {
    const ctx = {};
    beginWorkflowScope(ctx, 'agent-a');
    // teammate 继承父工具面后回头再调 → 调用者 agent 不同 → 判为自指回路
    expect(isNestedWorkflowCall(ctx, 'agent-b')).toBe(true);
    // 同一会话里另一个顶层调用（同一个 agent）→ 放行
    expect(isNestedWorkflowCall(ctx, 'agent-a')).toBe(false);
    // 拿不到调用者身份时无法判定 → 不误伤
    expect(isNestedWorkflowCall(ctx, undefined)).toBe(false);
    endWorkflowScope(ctx);
    expect(isNestedWorkflowCall(ctx, 'agent-b')).toBe(false);
  });

  it('嵌套 begin/end 计数：内层结束后外层作用域仍在', () => {
    const ctx = {};
    beginWorkflowScope(ctx, 'agent-a');
    beginWorkflowScope(ctx, 'agent-a');
    endWorkflowScope(ctx);
    expect(isInsideWorkflow(ctx)).toBe(true);
    endWorkflowScope(ctx);
    expect(isInsideWorkflow(ctx)).toBe(false);
  });

  it('注册表：set/get/clear 按 ctx 绑定引擎', () => {
    const ctx = {};
    expect(getWorkflowEngine(ctx)).toBeUndefined();
    const engine = new WorkflowEngine({ ctx: asContext(teamCtx()), parent: { id: 'parent-1' } });
    setWorkflowEngine(ctx, engine);
    expect(getWorkflowEngine(ctx)).toBe(engine);
    clearWorkflowEngine(ctx);
    expect(getWorkflowEngine(ctx)).toBeUndefined();
  });
});
