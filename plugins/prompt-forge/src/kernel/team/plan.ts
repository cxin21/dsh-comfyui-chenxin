/**
 * pack 声明的跳表（spec 2026-12-01-agent-team-rewrite-design §2.2 / §4.1）。
 *
 * **拓扑按 pack 定，五跳只是 anima 的**——krea2 是一跳，h3 是分镜链。
 * 这里只描述「有哪些 hop、谁依赖谁」，不含任何执行细节。
 */

import type { PackGate } from '../pack/types.js';
import type { ArtifactParts } from './artifact.js';

export interface HopSpec {
  /** 1 起，必须在整个跳表内唯一。 */
  readonly hop: number;
  readonly role: string;
  /** 可选跳：失败不会让整次出稿失败，只会记 parked 并继续。 */
  readonly optional?: boolean;
  /** 依赖的上游 hop 号；缺省表示依赖所有更小的 hop。 */
  readonly consumes?: readonly number[];
  /** 该跳允许的最大轮次，缺省 1（即不修复）。 */
  readonly maxRounds?: number;
}

export interface PackTeamPlan {
  readonly hops: readonly HopSpec[];
  /**
   * pack 专属断言：拿到交付物后追加校验（例如 anima 的 tag 预算、h3 的切点格式）。
   * 返回 critical gate 即拒绝该 hop。
   */
  readonly assertArtifact?: (
    parts: ArtifactParts,
    all: ReadonlyMap<number, string>,
  ) => readonly PackGate[];
  /** 交付物长度上限覆盖（缺省走 artifact.ts 的 MAX_DELIVERY_CHARS）。 */
  readonly maxDeliveryChars?: number;
}

/** 跳表自检：号唯一、依赖只指向更小的 hop、可选跳不得被依赖。 */
export function validatePlan(plan: PackTeamPlan): string[] {
  const errors: string[] = [];
  const seen = new Set<number>();
  for (const spec of plan.hops) {
    if (!Number.isInteger(spec.hop) || spec.hop < 1) {
      errors.push(`hop 号非法：${spec.hop}`);
      continue;
    }
    if (seen.has(spec.hop)) errors.push(`hop 号重复：${spec.hop}`);
    seen.add(spec.hop);
    if (spec.role.trim() === '') errors.push(`hop ${spec.hop} 的 role 为空`);
    for (const dep of spec.consumes ?? []) {
      if (dep >= spec.hop) errors.push(`hop ${spec.hop} 依赖了不自更低的上游 ${dep}`);
    }
  }
  for (const spec of plan.hops) {
    for (const dep of spec.consumes ?? []) {
      const upstream = plan.hops.find((h) => h.hop === dep);
      if (upstream?.optional === true) {
        errors.push(`hop ${spec.hop} 依赖了可选跳 ${dep}`);
      }
    }
  }
  if (plan.hops.length === 0) errors.push('跳表为空');
  return errors;
}
