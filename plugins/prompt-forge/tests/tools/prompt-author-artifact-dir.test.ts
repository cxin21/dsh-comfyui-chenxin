/**
 * 2026-12-01 I6 命名空间（不变式 6）单测：默认产物目录按 generation_id 隔离。
 * 背景实证：h3 005/008 并发出稿时 storyboard.json 互相覆盖（当时全部落
 * `temp/prompt-forge/untitled/`，后写覆盖先写，005 宁存 null 不抄坏文件）。
 * 契约：
 *  - 有 generationId → `<projectSlug>-<generationId>`，两个不同 generation 永不同目录
 *  - base 超 47 字符截短，suffix（generationId，26 字符量级）恒保留，总长 ≤80
 *    （PROJECT_SEGMENT `^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$` 上限，超长会炸 unsafe_artifact_directory）
 *  - 无 generationId → 回退 projectSlug（人工复用同一目录是显式意图）
 *  - 空/非法 project → 'untitled'
 */
import { describe, expect, it } from 'vitest';
import { artifactDirectoryName } from '../../src/tools/prompt-author.js';

const GEN = 'gen_1796100877901_abc123';

describe('artifactDirectoryName (I6 命名空间)', () => {
  it('有 generationId → project-gen 隔离目录', () => {
    expect(artifactDirectoryName('demo', GEN)).toBe(`demo-${GEN}`);
  });

  it('无 generationId → 回退 project 名', () => {
    expect(artifactDirectoryName('demo', undefined)).toBe('demo');
  });

  it('空/非法 project → untitled', () => {
    expect(artifactDirectoryName('', GEN)).toBe(`untitled-${GEN}`);
    expect(artifactDirectoryName(undefined, GEN)).toBe(`untitled-${GEN}`);
    expect(artifactDirectoryName('///空格///', GEN)).toBe(`untitled-${GEN}`);
  });

  it('总长恒 ≤80（PROJECT_SEGMENT 上限）：超长 project 截短但 suffix 恒保留', () => {
    const longProject = 'a'.repeat(120);
    const dir = artifactDirectoryName(longProject, GEN);
    expect(dir.length).toBeLessThanOrEqual(80);
    expect(dir.endsWith(`-${GEN}`)).toBe(true);
    // base 截到 47：47 + 1('-') + GEN 长度
    expect(dir.length).toBe(47 + 1 + GEN.length);
  });

  it('两个不同 generation 同 project → 不同目录（防并发互踩的核心断言）', () => {
    const a = artifactDirectoryName('demo', 'gen_1111111111111_aaaa');
    const b = artifactDirectoryName('demo', 'gen_2222222222222_bbbb');
    expect(a).not.toBe(b);
  });

  it('project 中的非法字符被归一化', () => {
    expect(artifactDirectoryName('my project/2026!!', GEN)).toBe(`my-project-2026-${GEN}`);
  });
});
