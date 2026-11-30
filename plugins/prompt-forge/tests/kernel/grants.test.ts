import { describe, expect, it } from 'vitest';
import { resolveRoleGrants } from '../../src/kernel/grants/resolve.js';
import { validateGrants } from '../../src/kernel/grants/validate.js';
import { GrantValidationError, type GrantDeclaration, type ToolOwnership } from '../../src/kernel/grants/types.js';

/**
 * 授权层契约（设计稿 §13）。
 *
 * 核心命题：**角色 A 拿不到角色 B 的专用工具/skill**。
 * 这条命题一旦破了，pack 化就没有隔离可言——所有角色最终共享一个工具面，
 * 「按模型分团队」只剩目录上的分。
 *
 * 三层解析的语义：并集 + deny 优先（顺序敏感）。
 * deny 是单调的：没有任何声明能把一个 deny 变回 allow。
 */

const GLOBAL_TOOLS = new Set(['prompt_compile', 'catalog_search', 'prompt_author']);
const PACK_TOOLS = new Set(['minimax_scenario']);
const ROLE_TOOLS = new Set(['anima_tag_verify']);
/** 插件实际注册的全部工具（global + pack + role 三层合起来）。 */
const REGISTERED_TOOLS = new Set([...GLOBAL_TOOLS, ...PACK_TOOLS, ...ROLE_TOOLS]);

const TOOL_OWNERS: Map<string, ToolOwnership> = new Map([
  ['prompt_compile', { scope: 'global' }],
  ['catalog_search', { scope: 'global' }],
  ['prompt_author', { scope: 'global' }],
  ['minimax_scenario', { scope: 'pack', owner: 'anima' }],
  ['anima_tag_verify', { scope: 'role', owner: 'anima/writer' }],
]);

function decl(partial: Partial<GrantDeclaration> = {}): GrantDeclaration {
  return partial;
}

describe('resolveRoleGrants — 三层并集', () => {
  it('global / pack / role 三层的工具按序并入', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl({ tools: [{ tool: 'catalog_search', scope: 'global', reason: '词表查询' }] }),
      packDecl: decl({ tools: [{ tool: 'minimax_scenario', scope: 'pack', reason: '场景模板' }] }),
      roleDecl: decl({
        tools: [
          { tool: 'anima_tag_verify', scope: 'role', declaredBy: 'anima/writer', reason: '成文时校验 tag' },
        ],
      }),
    });
    expect([...g.tools].sort()).toEqual(['anima_tag_verify', 'catalog_search', 'minimax_scenario']);
    expect(g.pack).toBe('anima');
    expect(g.role).toBe('writer');
  });

  it('scope 与层级不匹配的 grant 被忽略（不是收进来再过滤）', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl({ tools: [{ tool: 'catalog_search', scope: 'pack', reason: '错层' }] }),
      packDecl: decl({ tools: [{ tool: 'minimax_scenario', scope: 'global', reason: '错层' }] }),
      roleDecl: decl(),
    });
    expect(g.tools.size).toBe(0);
  });

  it('role 层只收 declaredBy 精确匹配本角色的项（横向越权在此被堵死）', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'auditor',
      global: decl(),
      packDecl: decl(),
      roleDecl: decl({
        tools: [
          { tool: 'anima_tag_verify', scope: 'role', declaredBy: 'anima/writer', reason: '别人的' },
        ],
      }),
    });
    expect(g.tools.has('anima_tag_verify')).toBe(false);
  });

  it('onlyRoles 把 pack 共享工具锁给特定角色', () => {
    const grants = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl(),
      packDecl: decl({
        tools: [
          { tool: 'minimax_scenario', scope: 'pack', onlyRoles: ['writer'], reason: '成文用' },
        ],
      }),
      roleDecl: decl(),
    });
    expect(grants.tools.has('minimax_scenario')).toBe(true);

    const other = resolveRoleGrants({
      pack: 'anima',
      role: 'auditor',
      global: decl(),
      packDecl: decl({
        tools: [
          { tool: 'minimax_scenario', scope: 'pack', onlyRoles: ['writer'], reason: '成文用' },
        ],
      }),
      roleDecl: decl(),
    });
    expect(other.tools.has('minimax_scenario')).toBe(false);
  });
});

describe('resolveRoleGrants — deny 优先且单调', () => {
  it('global 的工具可以被 pack 层 deny 掉', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl({ tools: [{ tool: 'catalog_search', scope: 'global', reason: '词表查询' }] }),
      packDecl: decl({ denyTools: ['catalog_search'] }),
      roleDecl: decl(),
    });
    expect(g.tools.has('catalog_search')).toBe(false);
  });

  it('global 可以被 deny——prompt_author 是全局工具但角色绝不能调它（自指回路）', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl({ tools: [{ tool: 'prompt_author', scope: 'global', reason: '全局基线' }] }),
      packDecl: decl(),
      roleDecl: decl({ denyTools: ['prompt_author'] }),
    });
    expect(g.tools.has('prompt_author')).toBe(false);
    expect(g.trace.some((t) => t.action === 'deny' && t.name === 'prompt_author')).toBe(true);
  });

  it('deny 之后没有任何一层能把它加回来', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl({ tools: [{ tool: 'catalog_search', scope: 'global', reason: '词表查询' }] }),
      packDecl: decl({ denyTools: ['catalog_search'] }),
      roleDecl: decl({
        tools: [{ tool: 'catalog_search', scope: 'role', declaredBy: 'anima/writer', reason: '再要一次' }],
      }),
    });
    expect(g.tools.has('catalog_search')).toBe(false);
  });

  it('deny 按 global → pack → role 依次应用，trace 留痕带来源层', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl({
        tools: [
          { tool: 'catalog_search', scope: 'global', reason: 'g' },
          { tool: 'prompt_compile', scope: 'global', reason: 'g2' },
        ],
        denyTools: ['catalog_search'],
      }),
      packDecl: decl({ denyTools: ['prompt_compile'] }),
      roleDecl: decl(),
    });
    const denies = g.trace.filter((t) => t.action === 'deny');
    expect(denies.map((t) => t.source)).toEqual(['global', 'pack']);
  });
});

describe('resolveRoleGrants — skills 去重与作用域覆盖', () => {
  it('同一 ref 多次声明时最具体的作用域胜出（role > pack > global）', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl({
        skills: [{ kind: 'pack-skill', ref: 'tag-basics.md', scope: 'global', inject: 'lazy', reason: 'g' }],
      }),
      packDecl: decl({
        skills: [{ kind: 'pack-skill', ref: 'tag-basics.md', scope: 'pack', inject: 'lazy', reason: 'p' }],
      }),
      roleDecl: decl({
        skills: [
          {
            kind: 'pack-skill',
            ref: 'tag-basics.md',
            scope: 'role',
            declaredBy: 'anima/writer',
            inject: 'always',
            reason: 'r',
          },
        ],
      }),
    });
    expect(g.skills.length).toBe(1);
    expect(g.skills[0]?.inject).toBe('always');
  });

  it('inject 缺省为 lazy（token 成本控制）', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl(),
      packDecl: decl({
        skills: [{ kind: 'pack-skill', ref: 'x.md', scope: 'pack', reason: 'p' }],
      }),
      roleDecl: decl(),
    });
    expect(g.skills[0]?.inject).toBe('lazy');
  });

  it('角色专用 skill 不出现在别的角色的 skills 里', () => {
    const writerSkills = [{ kind: 'pack-skill' as const, ref: 'tag-order.md', scope: 'role' as const, reason: 'w' }];
    const writer = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl(),
      packDecl: decl(),
      roleDecl: decl({
        skills: [{ ...writerSkills[0], declaredBy: 'anima/writer' }],
      }),
    });
    expect(writer.skills.map((s) => s.ref)).toEqual(['tag-order.md']);

    const auditor = resolveRoleGrants({
      pack: 'anima',
      role: 'auditor',
      global: decl(),
      packDecl: decl(),
      roleDecl: decl(),
    });
    expect(auditor.skills.map((s) => s.ref)).toEqual([]);
  });

  it('denySkills 按 ref 移除', () => {
    const g = resolveRoleGrants({
      pack: 'anima',
      role: 'writer',
      global: decl(),
      packDecl: decl({
        skills: [{ kind: 'pack-skill', ref: 'x.md', scope: 'pack', reason: 'p' }],
      }),
      roleDecl: decl({ denySkills: ['x.md'] }),
    });
    expect(g.skills.length).toBe(0);
  });
});

describe('validateGrants — 加载期 fail-fast', () => {
  const base = {
    pack: 'anima',
    role: 'writer',
    registeredTools: REGISTERED_TOOLS,
    toolOwners: TOOL_OWNERS,
    knownDshSkills: new Set(['camera-image']),
  };

  it('未注册的工具 → unknown_tool_grant', () => {
    expect(() =>
      validateGrants({
        ...base,
        declaration: decl({ tools: [{ tool: 'nonexistent', scope: 'global', reason: 'r' }] }),
      }),
    ).toThrowError(GrantValidationError);
    try {
      validateGrants({
        ...base,
        declaration: decl({ tools: [{ tool: 'nonexistent', scope: 'global', reason: 'r' }] }),
      });
    } catch (e) {
      expect((e as GrantValidationError).code).toBe('unknown_tool_grant');
    }
  });

  it('理由为空 → missing_grant_reason', () => {
    expect(() =>
      validateGrants({
        ...base,
        declaration: decl({ tools: [{ tool: 'catalog_search', scope: 'global', reason: '   ' }] }),
      }),
    ).toThrowError(/missing_grant_reason/);
  });

  it('角色专用工具以共享作用域声明 → shared_grant_inside_role_dir', () => {
    try {
      validateGrants({
        ...base,
        declaration: decl({
          tools: [{ tool: 'anima_tag_verify', scope: 'pack', reason: 'r' }],
        }),
      });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as GrantValidationError).code).toBe('shared_grant_inside_role_dir');
    }
  });

  it('角色专用工具的 declaredBy 与角色不符 → role_tool_outside_role_dir', () => {
    try {
      validateGrants({
        ...base,
        declaration: decl({
          tools: [
            { tool: 'anima_tag_verify', scope: 'role', declaredBy: 'anima/auditor', reason: 'r' },
          ],
        }),
      });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as GrantValidationError).code).toBe('role_tool_outside_role_dir');
    }
  });

  it('未注册的 skill-A → unknown_dsh_skill', () => {
    try {
      validateGrants({
        ...base,
        declaration: decl({
          skills: [{ kind: 'dsh-skill', ref: 'nope-skill', scope: 'global', reason: 'r' }],
        }),
      });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as GrantValidationError).code).toBe('unknown_dsh_skill');
    }
  });

  it('summary 超长 → summary_too_long', () => {
    expect(() =>
      validateGrants({
        ...base,
        declaration: decl({
          skills: [
            {
              kind: 'pack-skill',
              ref: 'x.md',
              scope: 'pack',
              reason: 'r',
              summary: 'x'.repeat(201),
            },
          ],
        }),
      }),
    ).toThrowError(/summary_too_long/);
  });

  it('引用别的 pack → cross_pack_reference', () => {
    try {
      validateGrants({
        ...base,
        knownPacks: new Set(['anima', 'h3']),
        declaration: decl({
          skills: [{ kind: 'pack-skill', ref: 'packs/h3/skills/x.md', scope: 'pack', reason: 'r' }],
        }),
      });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as GrantValidationError).code).toBe('cross_pack_reference');
    }
  });

  it('路径逃逸 → cross_pack_reference', () => {
    expect(() =>
      validateGrants({
        ...base,
        declaration: decl({
          skills: [{ kind: 'pack-skill', ref: '../other/x.md', scope: 'pack', reason: 'r' }],
        }),
      }),
    ).toThrowError(/cross_pack_reference/);
  });

  it('skill 文件不存在 → missing_skill_file', () => {
    try {
      validateGrants({
        ...base,
        resolveSkillFile: () => undefined,
        declaration: decl({
          skills: [{ kind: 'pack-skill', ref: 'missing.md', scope: 'pack', reason: 'r' }],
        }),
      });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as GrantValidationError).code).toBe('missing_skill_file');
    }
  });

  it('同一层里同一 ref 的 inject 冲突 → conflicting_skill_inject', () => {
    expect(() =>
      validateGrants({
        ...base,
        declaration: decl({
          skills: [
            { kind: 'pack-skill', ref: 'x.md', scope: 'pack', inject: 'always', reason: 'r' },
            { kind: 'pack-skill', ref: 'x.md', scope: 'pack', inject: 'lazy', reason: 'r' },
          ],
        }),
      }),
    ).toThrowError(/conflicting_skill_inject/);
  });

  it('角色专用 skill 的路径里没有角色段 → role_skill_outside_role_dir', () => {
    try {
      validateGrants({
        ...base,
        declaration: decl({
          skills: [
            { kind: 'pack-skill', ref: 'skills/shared/x.md', scope: 'role', declaredBy: 'anima/writer', reason: 'r' },
          ],
        }),
      });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as GrantValidationError).code).toBe('role_skill_outside_role_dir');
    }
  });
});
