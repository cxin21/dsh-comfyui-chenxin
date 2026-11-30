/**
 * captain 编排计划契约（spec docs/specs/2026-11-24-captain-orchestration-design.md，M1）：
 * 船长出计划、代码执行——本模块只承载**白名单计划**的类型、校验与 fallback。
 * 硬约束（spec §0）：
 *   1. 每个字段映射具体质量机制（spec §2.1 表）；映射不出的决策不进契约。
 *   2. 不劣于现状：fallbackPlan 逐字段等于现状行为（enrich full / single / local×2 / 用户生效档）。
 *   3. 质量底座不可被计划改动——机器门、D7 回退、A4 角色分离代码独占，本模块无执行权。
 * M1 执行面：仅 enrich.depth / repair.maxRounds / auditor.mode 三旋钮真实消费；
 *   draft.dual（M3）、repair.rewrite（M2）为声明保留位——校验放行、执行层降级 + advisory
 *   （planDeferredAdvisories）。
 */
export type ReviewMode = 'off' | 'fast' | 'strict';

export interface CaptainPlanV1 {
  enrich: { depth: 'lean' | 'full' };
  draft: { strategy: 'single' | 'dual' };
  repair: { strategy: 'local' | 'rewrite' | 'escalate'; maxRounds: 1 | 2 | 3 };
  auditor: { mode: ReviewMode };
}

/** 校验入参：用户 judge_mode 生效档与是否显式声明（显式 off/strict 锁死，见不变式 1） */
export interface CaptainPlanUser {
  /** 用户显式传过的 judge_mode；未传 = undefined */
  judgeModeExplicit?: ReviewMode;
  /** 生效档（含缺省 fast） */
  judgeMode: ReviewMode;
}

/** 船长计划解析终态：plan=null = fallback（行为=现状），reason 必给 */
export interface ResolvedCaptainPlan {
  plan: CaptainPlanV1 | null;
  source: 'llm' | 'fallback';
  reason?: string;
}

export type CaptainPlanValidation =
  | { ok: true; plan: CaptainPlanV1 }
  | { ok: false; errors: string[] };

/** fallback = 现状行为逐字段（spec §3.3：maxRounds=2 即 MAX_CORRECTIONS 现值） */
export function fallbackPlan(user: CaptainPlanUser): CaptainPlanV1 {
  return {
    enrich: { depth: 'full' },
    draft: { strategy: 'single' },
    repair: { strategy: 'local', maxRounds: 2 },
    auditor: { mode: user.judgeMode },
  };
}

/**
 * 校验器（spec §3.2）。拒收即逐条 errors[]，调用方给船长一次修复重问机会。
 * 不变式：
 *   1. auditor.mode 单调只升不降：显式 off/strict 锁死；fast 或未声明（生效档 fast）
 *      只可升至 strict——审计每轮必跑是 09-17 质量底线，船长无权降档；
 *   2. draft.strategy='dual' 要求 auditor.mode≠off（没有评审员的择优是掷硬币）；
 *   3. repair.maxRounds ∈ {1,2,3}（校验层与执行层双重硬上限）。
 */
export function validateCaptainPlan(raw: unknown, user: CaptainPlanUser): CaptainPlanValidation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['顶层必须是 JSON 对象'] };
  }
  const o = raw as Record<string, unknown>;
  const errors: string[] = [];
  const KNOWN = ['enrich', 'draft', 'repair', 'auditor'];
  for (const k of Object.keys(o)) {
    if (!KNOWN.includes(k)) errors.push(`未知字段:${k}（白名单 ${KNOWN.join('/')})`);
  }

  const enrich = section(o, 'enrich', ['depth'], errors);
  let depth: 'lean' | 'full' = 'full';
  if (enrich && enrich.depth !== undefined) {
    if (enrich.depth === 'lean' || enrich.depth === 'full') depth = enrich.depth;
    else errors.push(`enrich.depth 枚举非法:${json(enrich.depth)}（允许 lean|full）`);
  }

  const draft = section(o, 'draft', ['strategy'], errors);
  let strategy: 'single' | 'dual' = 'single';
  if (draft && draft.strategy !== undefined) {
    if (draft.strategy === 'single' || draft.strategy === 'dual') strategy = draft.strategy;
    else errors.push(`draft.strategy 枚举非法:${json(draft.strategy)}（允许 single|dual）`);
  }

  const repair = section(o, 'repair', ['strategy', 'maxRounds'], errors);
  let repairStrategy: 'local' | 'rewrite' | 'escalate' = 'local';
  let maxRounds: 1 | 2 | 3 = 2;
  if (repair) {
    if (repair.strategy !== undefined) {
      if (repair.strategy === 'local' || repair.strategy === 'rewrite' || repair.strategy === 'escalate') {
        repairStrategy = repair.strategy;
      } else errors.push(`repair.strategy 枚举非法:${json(repair.strategy)}（允许 local|rewrite|escalate）`);
    }
    if (repair.maxRounds !== undefined) {
      const n = repair.maxRounds;
      if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 3) maxRounds = n as 1 | 2 | 3;
      else errors.push(`repair.maxRounds 非法:${json(n)}（整数 1-3）`);
    }
  }

  const auditor = section(o, 'auditor', ['mode'], errors);
  let mode: ReviewMode = user.judgeMode;
  if (auditor && auditor.mode !== undefined) {
    if (auditor.mode === 'off' || auditor.mode === 'fast' || auditor.mode === 'strict') mode = auditor.mode;
    else errors.push(`auditor.mode 枚举非法:${json(auditor.mode)}（允许 off|fast|strict）`);
  }

  // 不变式 1：单调只升不降（显式声明即契约）
  if (user.judgeModeExplicit !== undefined) {
    const declared = user.judgeModeExplicit;
    const okMode =
      declared === 'off'
        ? mode === 'off'
        : declared === 'strict'
          ? mode === 'strict'
          : mode === 'fast' || mode === 'strict';
    if (!okMode) {
      errors.push(
        `auditor.mode:${mode} 与用户显式 judge_mode=${declared} 冲突（off/strict 锁死；fast 只可升 strict，禁止降档）`,
      );
    }
  } else if (mode === 'off') {
    errors.push('auditor.mode:off 非法——用户未声明 judge_mode（生效档 fast），船长不得降档关闭评审');
  }
  // 不变式 2：双稿必须有评审员
  if (strategy === 'dual' && mode === 'off') {
    errors.push('draft.strategy:dual 要求 auditor.mode≠off（没有评审员的择优是掷硬币）');
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, plan: { enrich: { depth }, draft: { strategy }, repair: { strategy: repairStrategy, maxRounds }, auditor: { mode } } };
}

/**
 * M1 执行面降级提示（spec §9「校验器保留该字段但执行层降级为默认 + advisory」）。
 * 仓库口径：参数被降级必须可观测（judge_mode 忽略口径同款）。
 */
export function planDeferredAdvisories(plan: CaptainPlanV1): string[] {
  const out: string[] = [];
  if (plan.draft.strategy === 'dual') {
    out.push('captain_plan_deferred:draft.dual（M3 未实现，按 single 执行）');
  }
  if (plan.repair.strategy === 'rewrite') {
    out.push('captain_plan_deferred:repair.rewrite（M2 未实现，按 local 执行）');
  }
  if (plan.repair.strategy === 'escalate') {
    out.push('captain_plan_deferred:repair.escalate（等价 local 语义，按现行为执行）');
  }
  return out;
}

function section(
  o: Record<string, unknown>,
  key: string,
  keys: string[],
  errors: string[],
): Record<string, unknown> | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    errors.push(`${key} 必须是对象`);
    return undefined;
  }
  const s = v as Record<string, unknown>;
  for (const k of Object.keys(s)) {
    if (!keys.includes(k)) errors.push(`${key} 未知字段:${k}（白名单 ${keys.join('/')})`);
  }
  return s;
}

function json(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
