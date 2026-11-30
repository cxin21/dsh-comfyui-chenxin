import { describe, expect, it } from 'vitest';
import {
  clearPackSkillsForTest,
  getPackSkillContent,
  getPackSkillContents,
  listPackSkillRefs,
  registerPackSkill,
} from '../../src/kernel/pack/skill-registry.js';
import { buildSkillPreamble } from '../../src/kernel/grants/enforce.js';
import type { RoleGrants } from '../../src/kernel/grants/types.js';
// import 即注册（副作用）：h3 的 anchor skill 在模块加载时进注册表。
import '../../src/packs/h3/skills/S-h3-anchor-validation.js';
import { H3_ANCHOR_VALIDATION_REF } from '../../src/packs/h3/skills/S-h3-anchor-validation.js';

const grantsWith = (skills: RoleGrants['skills']): RoleGrants => ({
  pack: 'h3',
  role: 'beat-director',
  tools: new Set<string>(),
  skills,
  trace: [],
});

/** ResolvedSkill 需要 resolved（解析出的路径/name）；测试里给个占位即可。 */
const skill = (
  ref: string,
  inject: 'always' | 'lazy',
  summary = 's',
): RoleGrants['skills'][number] => ({
  kind: 'pack-skill',
  ref,
  inject,
  summary,
  resolved: `src/packs/h3/${ref}`,
});

describe('pack-skill 注册表（§14.3 载体）', () => {
  it('按 (pack, ref) 取回正文；未知组合返回 undefined', () => {
    expect(getPackSkillContent('h3', H3_ANCHOR_VALIDATION_REF)).toContain('# H3 锚点与字段形态校验');
    expect(getPackSkillContent('h3', 'skills/nope.ts')).toBeUndefined();
    // 同名 ref 在别的 pack 下不应命中（key 含 pack 前缀）
    expect(getPackSkillContent('anima', H3_ANCHOR_VALIDATION_REF)).toBeUndefined();
  });

  it('listPackSkillRefs 只列本 pack 的 ref', () => {
    expect(listPackSkillRefs('h3')).toContain(H3_ANCHOR_VALIDATION_REF);
    expect(listPackSkillRefs('anima')).not.toContain(H3_ANCHOR_VALIDATION_REF);
  });

  it('getPackSkillContents 批量取，缺失项静默跳过', () => {
    const map = getPackSkillContents('h3', [H3_ANCHOR_VALIDATION_REF, 'skills/missing.ts']);
    expect([...map.keys()]).toEqual([H3_ANCHOR_VALIDATION_REF]);
  });

  it('重复注册同 key 覆盖旧值（后写胜出）', () => {
    registerPackSkill('h3', 'skills/dup-probe.ts', 'A');
    registerPackSkill('h3', 'skills/dup-probe.ts', 'B');
    expect(getPackSkillContent('h3', 'skills/dup-probe.ts')).toBe('B');
  });

  it('clearPackSkillsForTest 清空全部（测试隔离用）', () => {
    clearPackSkillsForTest();
    expect(listPackSkillRefs('h3')).toEqual([]);
    // 清空后重建，避免污染同文件后续用例
    registerPackSkill('h3', H3_ANCHOR_VALIDATION_REF, 'restored');
    expect(getPackSkillContent('h3', H3_ANCHOR_VALIDATION_REF)).toBe('restored');
  });
});

describe('§14.2 作用域不变式', () => {
  it('I1：共享 skill 的 ref 不含任何角色段', () => {
    const segments = H3_ANCHOR_VALIDATION_REF.split('/');
    const roleSegments = [
      'author',
      'enrich',
      'writer',
      'auditor',
      'repairer',
      'script-analyst',
      'beat-director',
      'continuity-auditor',
    ];
    for (const seg of segments) expect(roleSegments).not.toContain(seg);
  });

  it('I3：规范 pack-root skill ref 不在私有下划线目录中', () => {
    const segments = H3_ANCHOR_VALIDATION_REF.split('/');
    expect(segments[0]).toBe('skills');
    expect(segments.some((segment) => segment.startsWith('_'))).toBe(false);
  });

  it('I2：角色专属 skill 的 ref 必须含该角色段（共享 ref 不受此约束）', () => {
    // 反向判据：一个含角色段的 ref 会被 I2 认出归属；共享 ref 不含任何角色段。
    const roleRef = 'agents/beat-director/skill/beat-rules.ts';
    expect(roleRef.split('/')).toContain('beat-director');
    expect(H3_ANCHOR_VALIDATION_REF.split('/')).not.toContain('beat-director');
  });
});

describe('§14 执行点 2b：skill 前言拼装', () => {
  it('always 注入全文，包进 <skills>', () => {
    const { preamble, injectedSkills } = buildSkillPreamble(
      grantsWith([skill('r/always.ts', 'always')]),
      new Map([['r/always.ts', 'FULL BODY']]),
    );
    expect(preamble).toContain('<skills>');
    expect(preamble).toContain('FULL BODY');
    expect(injectedSkills).toEqual(['r/always.ts']);
  });

  it('lazy 只注入摘要行，包进 <available_skills>', () => {
    const { preamble, injectedSkills } = buildSkillPreamble(
      grantsWith([skill('r/lazy.ts', 'lazy', '按需展开')]),
      new Map([['r/lazy.ts', 'FULL BODY']]),
    );
    expect(preamble).toContain('<available_skills>');
    expect(preamble).toContain('按需展开');
    expect(preamble).not.toContain('FULL BODY');
    // injectedSkills = 「进了前言的 ref」——lazy 只给摘要但确实进了前言，故仍在列。
    expect(injectedSkills).toEqual(['r/lazy.ts']);
  });

  it('内容缺失的 ref 不注入也不抛错（软隔离）', () => {
    const { preamble, injectedSkills } = buildSkillPreamble(
      grantsWith([skill('r/missing.ts', 'always')]),
      new Map(),
    );
    expect(preamble).toBe('');
    expect(injectedSkills).toEqual([]);
  });

  it('没有 skill 授权时返回空串', () => {
    expect(buildSkillPreamble(grantsWith([]), new Map()).preamble).toBe('');
  });
});
