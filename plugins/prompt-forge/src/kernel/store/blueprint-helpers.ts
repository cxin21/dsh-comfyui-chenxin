/**
 * 蓝图投影的通用只读工具（kernel 侧）。
 *
 * 这些函数只读 `BlueprintV1`（kernel 自有 schema），不涉及任何方言知识，因此属 §7 的
 * 「kernel 共享积木」：两个 pack 的投影器都调用它们，避免各自复制一份等价实现。
 */
import type { BlueprintV1, Character, NegativeConstraint } from './blueprint-schema.js';

/** 角色 id → 稳定编号（按 core.characters 顺序，1 起） */
export function subjectLabelsOf(bp: BlueprintV1): Map<string, number> {
  const m = new Map<string, number>();
  (bp.core.characters ?? []).forEach((c, i) => m.set(c.id, i + 1));
  return m;
}

/** soft 负向 → 正向改写短语：例 {target:'文字', attribute:'字幕'} → 「无字幕纯净画面」；无 attribute 用 target */
export function softRewriteOf(n: NegativeConstraint): string {
  return `无${n.attribute ?? n.target}纯净画面`;
}

/** continuity_lock 角色的 appearance_anchors 汇总（投影进涉及镜头的首句，防漂移） */
export function continuityAnchorsOf(bp: BlueprintV1, who: string[] | undefined): string[] {
  const characters = bp.core.characters ?? [];
  return (who ?? [])
    .map((id) => characters.find((c) => c.id === id))
    .filter((c): c is Character => c !== undefined && c.continuity_lock === true)
    .flatMap((c) => c.appearance_anchors);
}
