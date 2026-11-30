/**
 * 蓝图投影的共享骨架（kernel 侧）——**不含任何 pack 的投影逻辑**。
 *
 * 归属裁决（§7 共享判定表 / 硬约束「kernel 不得依赖 pack」）：
 *   - hard 负向拒绝、soft 负向改写留痕、投影 advisory 的模块级累加，
 *     是「投影这件事本身」的公共语义，两个 pack 都要用，归 kernel；
 *   - `projectToH3` / `projectToAnima` 的映射规则是各 pack 的方言知识，归 pack。
 *
 * 因此 kernel 只留这里的状态与错误类型，投影器搬进 `packs/<id>/pipeline/project.ts`。
 */

/** hard 负向（内容安全类）在投影前应由调用方过滤；投影器遇 hard 直接拒绝（spec §8.1 档 3） */
export class BlueprintHardNegativeError extends Error {
  constructor(target: string) {
    super(`hard negative constraint found during projection: ${target}`);
    this.name = 'BlueprintHardNegativeError';
  }
}

/** 模块级 advisory：每次投影前清空；soft 负向改写等写入（spec §8.1 档 2 advisory 标记） */
let advisories: string[] = [];

/** 投影开始时清空（每个 pack 的投影器入口调用一次） */
export function resetProjectAdvisories(): void {
  advisories = [];
}

/** 投影过程中追加一条 advisory */
export function pushProjectAdvisory(text: string): void {
  advisories.push(text);
}

/** 最近一次投影的 advisory 文案快照（返回拷贝，避免外部引用被下次投影清空） */
export function lastProjectAdvisories(): string[] {
  return [...advisories];
}
