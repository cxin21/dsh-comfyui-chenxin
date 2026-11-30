import { describe, expect, it } from 'vitest';
import { buildRolePrompt, RoleToolGuard } from '../../src/kernel/grants/enforce.js';
import type { AgentRole } from '../../src/kernel/pack/types.js';
import type { RoleGrants } from '../../src/kernel/grants/types.js';

/**
 * 执行点 2 / 3 的契约（设计稿 §13.5）。
 *
 * 核心命题：**不在 grants 里的 skill 根本不被读**（模型内软隔离的唯一实现方式），
 * 以及**角色拿不到未授权的工具**（模型外硬隔离）。
 */

const role: AgentRole = {
  id: 'writer',
  name: 'writer',
  persona: '你是成文角色。',
  outputSchema: { name: 'WriterOutput', json: { type: 'object' } },
  blocks: () => [],
  rules: ['不得输出字典外的 tag'],
};

function grantsOf(overrides: Partial<RoleGrants>): RoleGrants {
  return {
    pack: 'anima',
    role: 'writer',
    tools: new Set(),
    skills: [],
    trace: [],
    ...overrides,
  };
}

describe('buildRolePrompt — skill 注入', () => {
  it('always 注入全文，lazy 只注入摘要行', () => {
    const built = buildRolePrompt({
      grants: grantsOf({
        skills: [
          { kind: 'pack-skill', ref: 'tag-order.md', inject: 'always', summary: '权重序', resolved: 'x' },
          { kind: 'pack-skill', ref: 'nl-tail.md', inject: 'lazy', summary: 'NL 尾写法', resolved: 'y' },
        ],
      }),
      role,
      taskText: '<task_persona>\n…\n</task_persona>',
      skillContent: new Map([
        ['tag-order.md', '权重序正文：identity < artist < appearance'],
        ['nl-tail.md', 'NL 尾正文：只写构图占比与光源物件'],
      ]),
    });
    expect(built.system).toContain('权重序正文：identity < artist < appearance');
    expect(built.system).not.toContain('NL 尾正文');
    expect(built.system).toContain('- nl-tail.md: NL 尾写法');
    expect(built.injectedSkills).toEqual(['tag-order.md', 'nl-tail.md']);
  });

  it('不在 grants 里的 skill 根本不被读——这是模型内唯一的隔离方式', () => {
    const built = buildRolePrompt({
      grants: grantsOf({}),
      role,
      taskText: 'x',
      skillContent: new Map([['secret-role-skill.md', '不该被看到的正文']]),
    });
    expect(built.system).not.toContain('不该被看到的正文');
    expect(built.injectedSkills).toEqual([]);
  });

  it('system 段 = persona + 注入的 skill，user 段 = 任务文本本体', () => {
    const built = buildRolePrompt({
      grants: grantsOf({}),
      role,
      taskText: '<output_contract>\n{"a":1}\n</output_contract>',
      skillContent: new Map(),
    });
    expect(built.system).toBe('你是成文角色。');
    expect(built.user).toBe('<output_contract>\n{"a":1}\n</output_contract>');
  });

  it('skill 全文缺失时跳过而不是注入空块', () => {
    const built = buildRolePrompt({
      grants: grantsOf({
        skills: [{ kind: 'pack-skill', ref: 'gone.md', inject: 'always', resolved: 'z' }],
      }),
      role,
      taskText: 'x',
      skillContent: new Map(),
    });
    expect(built.system).toBe('你是成文角色。');
    expect(built.injectedSkills).toEqual([]);
  });
});

describe('RoleToolGuard — 模型之外的硬隔离', () => {
  function fakeCtx(): { ctx: never; calls: Array<{ name: string; agentId?: string }> } {
    const calls: Array<{ name: string; agentId?: string }> = [];
    const ctx = {
      tools: {
        guard(guard: (e: { name: string; agent?: { id?: string; name?: string } }) => string | undefined) {
          (ctx as unknown as { __guard?: unknown }).__guard = guard;
          return () => {
            (ctx as unknown as { __guard?: unknown }).__guard = undefined;
          };
        },
      },
    };
    return { ctx: ctx as never, calls };
  }

  function runGuard(
    ctx: never,
    name: string,
    agentId?: string,
    agentName?: string,
  ): string | undefined {
    const holder = ctx as unknown as {
      __guard?: (e: { name: string; agent?: { id?: string; name?: string } }) => string | undefined;
    };
    return holder.__guard?.({
      name,
      ...(agentId !== undefined || agentName !== undefined
        ? { agent: { ...(agentId !== undefined ? { id: agentId } : {}), ...(agentName !== undefined ? { name: agentName } : {}) } }
        : {}),
    });
  }

  it('未授权工具被拒，且理由带上可用工具清单', () => {
    const { ctx } = fakeCtx();
    const guard = new RoleToolGuard(ctx);
    guard.register('agent-1', { pack: 'anima', role: 'writer', allowed: new Set(['catalog_search']) });
    const reason = runGuard(ctx, 'prompt_author', 'agent-1');
    expect(reason).toMatch(/tool_not_granted/);
    expect(reason).toContain('catalog_search');
    guard.dispose();
  });

  it('已授权工具放行', () => {
    const { ctx } = fakeCtx();
    const guard = new RoleToolGuard(ctx);
    guard.register('agent-1', { pack: 'anima', role: 'writer', allowed: new Set(['catalog_search']) });
    expect(runGuard(ctx, 'catalog_search', 'agent-1')).toBeUndefined();
    guard.dispose();
  });

  it('未登记的 Prompt Forge 角色 agent ID 拒绝工具调用', () => {
    const { ctx } = fakeCtx();
    const guard = new RoleToolGuard(ctx);
    guard.register('writer-known-id', { pack: 'anima', role: 'writer', allowed: new Set(['catalog_search']) });
    expect(runGuard(ctx, 'prompt_author', 'writer-unknown-id', 'pm-writer')).toMatch(/tool_not_granted/);
    guard.dispose();
  });

  it('未标记的顶层调用放行', () => {
    const { ctx } = fakeCtx();
    const guard = new RoleToolGuard(ctx);
    expect(runGuard(ctx, 'prompt_author')).toBeUndefined();
    guard.dispose();
  });

  it('不属于 Prompt Forge 的外部 agent 放行', () => {
    const { ctx } = fakeCtx();
    const guard = new RoleToolGuard(ctx);
    expect(runGuard(ctx, 'prompt_author', 'external-agent-id', 'other-plugin-researcher')).toBeUndefined();
    guard.dispose();
  });

  it('缺少 host runtime guard 时 fail-fast，不创建 fail-open 实例', () => {
    expect(() => new RoleToolGuard({ tools: {} } as never)).toThrow(/role_tool_guard_unavailable/);
  });

  it('角色之间互不可见：A 登记后，B 的 agent 拿不到 A 的工具', () => {
    const { ctx } = fakeCtx();
    const guard = new RoleToolGuard(ctx);
    guard.register('agent-writer', { pack: 'anima', role: 'writer', allowed: new Set(['catalog_search']) });
    guard.register('agent-auditor', { pack: 'anima', role: 'auditor', allowed: new Set([]) });
    expect(runGuard(ctx, 'catalog_search', 'agent-auditor')).toMatch(/tool_not_granted/);
    expect(runGuard(ctx, 'catalog_search', 'agent-writer')).toBeUndefined();
    guard.dispose();
  });

  it('注销后不再约束，dispose 幂等', () => {
    const { ctx } = fakeCtx();
    const guard = new RoleToolGuard(ctx);
    guard.register('agent-1', { pack: 'anima', role: 'writer', allowed: new Set([]) });
    expect(guard.size).toBe(1);
    guard.unregister('agent-1');
    expect(guard.size).toBe(0);
    expect(runGuard(ctx, 'prompt_author', 'agent-1')).toBeUndefined();
    guard.dispose();
    guard.dispose();
  });
});
