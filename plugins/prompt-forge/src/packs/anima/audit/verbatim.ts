/**
 * verbatim 约束提取（2026-11-24 根因③修复，零 LLM）：
 * 从用户原始 input 确定性提取「必须逐字出现在最终产物中」的片段——
 * ① 双引号/单引号短语；② 命名标识（ChenXin-01 / cyber_punk 形连字 token）。
 * 动机（真实会话 gen_1789521620450 实证）：deterministicCompose 回退把蓝图语义重排后，
 * 用户点名要的刻字「ChenXin-01」从成稿消失——LLM 蓝图字段不承载用户原话，
 * 回退组装也没有 verbatim 通道。提取结果注入蓝图 verbatim_constraints 字段后：
 * writer prompt 带硬性约束、回退组装追加 tag、机审 verbatim_constraint_missing 拦截丢失。
 */
import type { SemanticBlueprint } from '../../../kernel/store/blueprint-semantic-schema.js';
import type { WriterOutput } from '../agents/writer/index.js';

const MAX_CONSTRAINTS = 8;
const MIN_LEN = 2;
const MAX_LEN = 80;

/** 命名标识：CamelCase/连字/下划线多段 token（ChenXin-01、DX-7、power_armor） */
const IDENT_RE = /\b[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+\b/g;

export function extractVerbatimConstraints(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string): void => {
    const s = raw.trim().replace(/\s+/g, ' ');
    if (s.length < MIN_LEN || s.length > MAX_LEN) return;
    if (/^[\d\s.,;:!?\-()]+$/.test(s)) return; // 纯数字/标点跳过
    const key = s.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };
  // ① 引号短语（双引号优先；单引号避免吃掉所有格 's）
  for (const m of input.matchAll(/"([^"]+)"/g)) push(m[1]);
  for (const m of input.matchAll(/(?<![A-Za-z])'([^']{2,})'(?![A-Za-z])/g)) push(m[1]);
  // ② 命名标识 token
  for (const m of input.matchAll(IDENT_RE)) push(m[0]);
  return out.slice(0, MAX_CONSTRAINTS);
}

/** verbatim 约束在产物中是否已逐字在场（tag 区或 NL 尾，大小写不敏感） */
export function missingVerbatim(out: WriterOutput, constraints: readonly string[]): string[] {
  const haystack = [...out.tags.map((t) => t.text), out.nl].join(' \n ').toLowerCase();
  return constraints.filter((c) => c.trim() !== '' && !haystack.includes(c.trim().toLowerCase()));
}

/** 注入辅助：给蓝图补 verbatim_constraints（调用方从用户 input 提取后调用） */
export function withVerbatimConstraints(bp: SemanticBlueprint, constraints: string[]): SemanticBlueprint {
  if (constraints.length === 0) return bp;
  const existing = new Set((bp.verbatim_constraints ?? []).map((c) => c.toLowerCase()));
  return {
    ...bp,
    verbatim_constraints: [...(bp.verbatim_constraints ?? []), ...constraints.filter((c) => !existing.has(c.toLowerCase()))],
  };
}
