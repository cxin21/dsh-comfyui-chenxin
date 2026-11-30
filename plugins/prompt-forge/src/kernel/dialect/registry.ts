import type { DialectContract } from './contract.js';

export type { DialectContract };
import type { Target } from '../types.js';

const dialects = new Map<Target, DialectContract>();

export function registerDialect(contract: DialectContract): void {
  if (dialects.has(contract.id)) throw new Error(`dialect already registered: ${contract.id}`);
  dialects.set(contract.id, contract);
}
/**
 * 方言注册表。
 *
 * `Target` 是 kernel 的类型层标识（`'anima' | 'h3' | 'sd' | 'generic'`）。
 * 查询入口接受 **string** 而非 `Target`：新增 pack 时不应被迫改 kernel 的封闭联合
 * （spec §11 判据「加模型只改 packs/<id>/** + registry 一行」）。类型层 `Target`
 * 的收敛留待第四 pack 阶段统一裁决（见 b16 记录的结构风险）。
 */
export function getDialect(target: string): DialectContract | undefined {
  return dialects.get(target as Target);
}
export function isDialectReady(target: string): boolean {
  return dialects.has(target as Target);
}
/** 仅测试用：清空注册表（模块级单例在 vitest 间的隔离） */
export function __resetDialectsForTests(): void {
  dialects.clear();
}
