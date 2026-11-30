import { describe, expect, it } from 'vitest';
import { extractVerbatimConstraints, withVerbatimConstraints } from '../../../src/packs/anima/audit/verbatim.js';
import type { SemanticBlueprint } from '../../../src/kernel/store/blueprint-semantic-schema.js';

describe('verbatim 约束提取（2026-11-24 根因③）', () => {
  it('提取双引号短语与命名标识', () => {
    const got = extractVerbatimConstraints('胸甲刻字 "ChenXin-01"，风格要 "cel shading"，机械左臂 + DX-7 认证');
    expect(got).toContain('ChenXin-01');
    expect(got).toContain('cel shading');
    expect(got).toContain('DX-7');
  });

  it('去重（大小写不敏感）、跳过纯数字标点、上限 8 条', () => {
    const got = extractVerbatimConstraints('"AB-1" "ab-1" "12345" "!!!" "X-2" "Y-3" "Z-4" "W-5" "V-6" "U-7" "T-8" "S-9"');
    expect(got.filter((c) => c.toLowerCase() === 'ab-1')).toHaveLength(1);
    expect(got).not.toContain('12345');
    expect(got.length).toBeLessThanOrEqual(8);
  });

  it('withVerbatimConstraints 合并去重且不改动原蓝图', () => {
    const bp = { verbatim_constraints: ['ChenXin-01'] } as SemanticBlueprint;
    const merged = withVerbatimConstraints(bp, ['chenxin-01', 'DX-7']);
    expect(merged.verbatim_constraints).toEqual(['ChenXin-01', 'DX-7']);
    expect(bp.verbatim_constraints).toEqual(['ChenXin-01']);
  });
});
