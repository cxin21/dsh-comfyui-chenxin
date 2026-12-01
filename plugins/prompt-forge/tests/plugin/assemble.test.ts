import { describe, expect, it } from 'vitest';
import { assemble, assertRegisteredTools, REGISTERED_TOOL_NAMES } from '../../src/plugin/assemble.js';
import { assertPacks, getPack, listPacks, listReadyPacks, PackAssemblyError } from '../../src/plugin/registry.js';
import { packDeclaration, roleDeclaration, resolvePackRoleGrants } from '../../src/kernel/pack/grants-decl.js';
import { validateGrants } from '../../src/kernel/grants/validate.js';
import { getPackSkillContent } from '../../src/kernel/pack/skill-registry.js';
import type { ModelPack } from '../../src/kernel/pack/types.js';
import animaPack from '../../src/packs/anima/pack.js';
import h3Pack from '../../src/packs/h3/pack.js';

describe('§9 装配校验', () => {
  it('apply 注册前校验工具名集合精确匹配声明（拒绝缺失、额外、重复）', () => {
    const tools = REGISTERED_TOOL_NAMES.map((name) => ({ name }));
    expect(() => assertRegisteredTools(tools)).not.toThrow();
    expect(() => assertRegisteredTools(tools.slice(1))).toThrow(/exact_tool_set_mismatch: missing=catalog_artist_add/);
    expect(() => assertRegisteredTools([...tools, { name: 'unexpected_tool' }])).toThrow(
      /exact_tool_set_mismatch: missing=-; unexpected=unexpected_tool/,
    );
    expect(() => assertRegisteredTools([...tools, tools[0]])).toThrow(
      /exact_tool_set_mismatch: missing=-; unexpected=-; duplicates=catalog_artist_add/,
    );
  });

  it('真实注册表通过全部不变式', () => {
    expect(() => assertPacks()).not.toThrow();
    expect(() => assemble()).not.toThrow();
  });

  it('listPacks 与 listReadyPacks 都只含三个 ready pack', () => {
    const all = listPacks();
    expect(all.map((p) => p.id)).toEqual(['anima', 'h3', 'krea2']);
    expect(listReadyPacks()).toContain('anima');
    expect(listReadyPacks()).toContain('h3');
    expect(listReadyPacks()).toContain('krea2');
    // 已移除的 pack 不得再出现在任何清单里（否则工具层会以为它能出稿）
    expect(listReadyPacks()).not.toContain('sd');
    expect(listReadyPacks()).not.toContain('midjourney');
  });

  it('getPack 未命中返回 undefined', () => {
    expect(getPack('nope')).toBeUndefined();
    expect(getPack('anima')?.id).toBe('anima');
  });

  it('id 重复 → duplicate_pack_id', () => {
    const dup = { ...animaPack, id: 'anima' } as ModelPack;
    expect(() => assemble({ packs: [animaPack, dup] })).toThrow(PackAssemblyError);
    try {
      assemble({ packs: [animaPack, dup] });
    } catch (e) {
      expect((e as PackAssemblyError).code).toBe('duplicate_pack_id');
    }
  });

  it('dialect.id 与 pack.id 不一致 → dialect_id_mismatch', () => {
    const mismatched = { ...animaPack, id: 'anima-probe' } as ModelPack;
    try {
      assemble({ packs: [mismatched] });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as PackAssemblyError).code).toBe('dialect_id_mismatch');
    }
  });

  it('角色为空 → empty_agents', () => {
    const empty = { ...animaPack, agents: { roles: {} } } as ModelPack;
    try {
      assemble({ packs: [empty] });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as PackAssemblyError).code).toBe('empty_agents');
    }
  });

  it('assertReady 失败 → pack_assert_ready_failed', () => {
    const broken = {
      ...animaPack,
      assertReady: () => {
        throw new Error('missing pack asset');
      },
    } as ModelPack;
    try {
      assemble({ packs: [broken] });
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as PackAssemblyError).code).toBe('pack_assert_ready_failed');
      expect((e as PackAssemblyError).message).toContain('missing pack asset');
    }
  });
});

describe('§13.4 执行点 1：加载期授权校验', () => {
  it('真实 pack 的每个角色声明都合法', () => {
    const registeredTools = new Set(REGISTERED_TOOL_NAMES);
    const toolOwners = new Map(REGISTERED_TOOL_NAMES.map((n) => [n, { scope: 'global' as const }]));
    for (const pack of [animaPack, h3Pack]) {
      const knownPacks = new Set(['anima', 'h3', 'sd']);
      expect(() =>
        validateGrants({
          pack: pack.id,
          role: '__pack__',
          declaration: packDeclaration(pack),
          registeredTools,
          toolOwners,
          knownDshSkills: new Set<string>(),
          knownPacks,
          resolveSkillFile: (ref) => (getPackSkillContent(pack.id, ref) !== undefined ? ref : undefined),
        }),
      ).not.toThrow();
      for (const role of Object.keys(pack.agents.roles)) {
        expect(() =>
          validateGrants({
            pack: pack.id,
            role,
            declaration: roleDeclaration(pack.agents, role),
            registeredTools,
            toolOwners,
            knownDshSkills: new Set<string>(),
            knownPacks,
            resolveSkillFile: (ref) => (getPackSkillContent(pack.id, ref) !== undefined ? ref : undefined),
          }),
        ).not.toThrow();
      }
    }
  });

  it('h3 的 anchor skill ref 能解析到已注册正文（§14 悬空引用已消除）', () => {
    expect(getPackSkillContent('h3', 'skills/S-h3-anchor-validation.ts')).toContain(
      '# H3 锚点与字段形态校验',
    );
  });

  it('Anima role declarations attach real skill bodies and only grant catalog search to writer/auditor/repairer', () => {
    const author = resolvePackRoleGrants(animaPack, 'author');
    const enrich = resolvePackRoleGrants(animaPack, 'enrich');
    const writer = resolvePackRoleGrants(animaPack, 'writer');
    const auditor = resolvePackRoleGrants(animaPack, 'auditor');
    const repairer = resolvePackRoleGrants(animaPack, 'repairer');

    expect(author?.skills.map((skill) => skill.ref)).toEqual(
      expect.arrayContaining(['agents/_shared/skill.ts', 'agents/author/skill.ts']),
    );
    expect(enrich?.skills.map((skill) => skill.ref)).toEqual(
      expect.arrayContaining(['agents/_shared/skill.ts', 'agents/enrich/skill.ts']),
    );
    expect(writer?.skills.map((skill) => skill.ref)).toEqual(
      expect.arrayContaining(['agents/_shared/skill.ts', 'agents/writer/skill.ts']),
    );
    expect(auditor?.skills.map((skill) => skill.ref)).toEqual(
      expect.arrayContaining(['agents/_shared/skill.ts', 'agents/auditor/skill.ts']),
    );
    expect(repairer?.skills.map((skill) => skill.ref)).toEqual(
      expect.arrayContaining(['agents/_shared/skill.ts', 'agents/repairer/skill.ts']),
    );

    expect(author?.tools.has('catalog_search')).toBe(false);
    expect(enrich?.tools.has('catalog_search')).toBe(false);
    expect(writer?.tools.has('catalog_search')).toBe(true);
    expect(auditor?.tools.has('catalog_search')).toBe(true);
    expect(repairer?.tools.has('catalog_search')).toBe(true);
  });
});
