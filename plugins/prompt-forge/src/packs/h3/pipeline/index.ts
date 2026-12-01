/**
 * directing 编排器（spec 2026-09-17-h3-agentic-directing-pipeline-design §3/§7/§8）：
 * S1 剧本分析（fail-fast）→ S2 Beat 导演（可选挂起等授权）→ S3 逐镜成文（单镜失败不阻塞）
 * → S4 双轨审核（机器门 ∥ pm-continuity-auditor 每镜必跑）→ S5 修复（受影响镜 ≤2 轮）。
 * 依赖全部注入——零 host 依赖、可全 mock 测试。
 * 降级语义（spec §8）：S1/S2 fail-fast；S3 单镜 prompt:null 不阻塞；S4 故障仅机器门；S5 耗尽保留产物。
 */
import { createHash } from 'node:crypto';
import type { ScriptIr, DirectingIr, DirectingBeat, DirectingShot, Stage, PurposeTag } from '../dialect/ir-schema.js';
import { DURATION_RANGES, PURPOSE_TAGS, validateScriptIr, validateDirectingIr } from '../dialect/ir-schema.js';
import { checkDirectingIr } from '../audit/continuity.js';
import { CallerCancelledError } from '../../../kernel/llm/cancel.js';
import { compileDirectingShot } from '../dialect/compile.js';
import { auditH3Full } from '../audit/rules.js';
import { buildH3Budget } from '../audit/budget.js';
import { planSuppliedH3References } from '../agents/reference-planner/index.js';
import {
  buildScriptAnalystPrompt, parseScriptIrOutput,
  buildBeatDirectorPrompt, parseBeatDirectorOutput,
  buildShotWriterPrompt, parseShotWriterOutput,
  buildContinuityAuditorPrompt, parseContinuityAuditorOutput,
  buildRepairerPrompt, parseRepairerOutput,
} from '../agents/prompts.js';
import type { EmitResult } from '../engineering/emit.js';
import type { Reference, VideoReference, AudioReference } from '../dialect/h3-shots.js';
import type { JudgeMode } from '../../../kernel/stage/types.js';

export interface DirectingDeps {
  scriptAnalystRunner?: (taskText: string) => Promise<string>;
  beatDirectorRunner?: (taskText: string) => Promise<string>;
  shotWriterRunner?: (taskText: string) => Promise<string>;
  auditorRunner?: (taskText: string) => Promise<string>;
  repairerRunner?: (taskText: string) => Promise<string>;
  /** 工程落盘缝（缺省内存态不写文件） */
  emit?: (ir: DirectingIr) => EmitResult | undefined;
}

export interface DirectingInput {
  /** 剧本文本（spec §3「剧本文本|文件路径」，文件形态由工具层读取后传入）；
   * resume（resumeStoryboard 在场）可省——省略时逐字对账与 hash 对账自然跳过 */
  script?: string;
  project?: string;
  awaitUserApproval?: boolean;
  rating?: string;
  /** Explicit caller-selected H3 generation stage. When absent and no assets are supplied, fresh scripts default to text-to-video. */
  stage?: Stage;
  /** Common prompt_author review mode; off skips only the optional LLM auditor, not deterministic gates. */
  judgeMode?: JudgeMode;
  /** R12（spec §5/§7 两段式确认续跑）：已批准方案（挂起态 storyboard 原样回传）——
   *  跳过 S1/S2，直接续跑 S3-S5；增量语义 R13 = 只重跑 null/违规镜 */
  resumeStoryboard?: DirectingIr;
  /** Existing caller references; preserve real records and never synthesize paths. */
  references?: unknown[];
}

export interface DirectingOutcome {
  ok: boolean;
  status: 'completed' | 'awaiting_approval';
  quality: 'passed' | 'degraded' | 'failed';
  storyboard: DirectingIr;
  gates: Array<{ rule: string; severity: string; detail: string; source: string }>;
  advisories: string[];
  corrections: number;
  /** S5 修复轮耗尽且仍有关键门（spec §7 loop_exhausted 语义） */
  loopExhausted: boolean;
  auditor?: { verdict: string; findings: unknown[]; shot_id?: string };
  trace: Array<{ name: string; ms: number }>;
}

const SHOTS_PER_REPAIR = 2;

/** P2-4c（对抗审查）：门 detail 点名镜/Beat 用词边界匹配——B01-S1 不得误伤 B01-S10（includes 子串陷阱） */
function mentionsId(detail: string, id: string): boolean {
  // P1-4（A 路审查）：id 来自 LLM 产出，可能含正则元字符——未转义会 SyntaxError 崩链
  const safe = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_-])${safe}(?![A-Za-z0-9_-])`).test(detail);
}

/**
 * S5 repairs prompt-layer content. purpose_tag is the only taxonomy field that may be corrected,
 * and only when the current tag makes the shot's duration invalid; final IR validation still runs.
 * Other blueprint fields (id/stage/reference_plan/continuity_handoff/direction/shot_intent) stay frozen.
 */
const REPAIRABLE_KEYS = new Set([
  'what', 'who', 'duration_seconds', 'shot_size', 'camera', 'transition', 'technique',
  'action', 'micro', 'carry', 'ambient', 'sound', 'music', 'dialogue',
]);
function pickRepairable(repaired: Record<string, unknown>, current: DirectingShot): Record<string, unknown> {
  const result = Object.fromEntries(Object.entries(repaired).filter(([key]) => REPAIRABLE_KEYS.has(key)));
  const currentRange = DURATION_RANGES[current.purpose_tag];
  const purposeTagMismatch = !currentRange ||
    current.duration_seconds < currentRange[0] || current.duration_seconds > currentRange[1];
  const candidate = repaired.purpose_tag;
  if (
    purposeTagMismatch &&
    typeof candidate === 'string' &&
    (PURPOSE_TAGS as readonly string[]).includes(candidate)
  ) {
    result.purpose_tag = candidate as PurposeTag;
  }
  return result;
}

/**
 * S2 产出确定性归一化（2026-11-26，真实出稿缺陷 A/B #46）。
 *
 * 实测：beat-director 对同一份 prompt 里的契约会「部分遵守」——S1 的 camera 是字符串，
 * S2/S3 却吐对象 `{framing, angle, lens, movement}`。下游 G-cameramotion 做 `String(shot.camera)`
 * 得到字面量 "[object Object]"，既报了 critical 又丢失了真实内容（运动语汇其实在 movement 里）。
 *
 * 这里不做语义猜测，只做**无损结构展开**：把对象的标量值按固定键序拼成一句话。
 * 判定门保持不变（仍然要求含运动语汇），因此这条只是「让门能看见真实文本」，不是放宽门。
 */
const CAMERA_OBJ_KEY_ORDER = ['framing', 'angle', 'lens', 'movement', 'note', 'description'] as const;
function flattenScalarish(v: unknown, depth = 0): string {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    return v.map((x) => flattenScalarish(x, depth + 1)).filter((s) => s !== '').join(', ');
  }
  if (typeof v === 'object' && depth < 2) {
    const o = v as Record<string, unknown>;
    const known = CAMERA_OBJ_KEY_ORDER.filter((k) => o[k] != null);
    const rest = Object.keys(o).filter((k) => !(CAMERA_OBJ_KEY_ORDER as readonly string[]).includes(k));
    const parts = [...known, ...rest]
      .map((k) => flattenScalarish(o[k], depth + 1))
      .filter((s) => s !== '');
    return parts.join('; ');
  }
  return '';
}
/** 只归一化「本应是字符串」的标量文本列；非对象/数组原样返回 */
function coerceTextField(v: unknown): unknown {
  if (typeof v === 'string' || v == null) return v;
  if (typeof v === 'object') {
    const flat = flattenScalarish(v);
    return flat === '' ? v : flat;
  }
  return v;
}
const COERCE_TEXT_SHOT_KEYS = [
  'what', 'who', 'shot_size', 'camera', 'action', 'micro', 'carry', 'ambient',
  'sound', 'music', 'transition', 'technique',
] as const;
function normalizeS2Shots(beats: DirectingBeat[]): { beats: DirectingBeat[]; coerced: string[]; projected: string[] } {
  const coerced: string[] = [];
  const projected: string[] = [];
  const out = beats.map((b, bi) => ({
    ...b,
    shots: (b.shots ?? []).map((s) => {
      const shot = { ...(s as unknown as Record<string, unknown>) };
      for (const k of COERCE_TEXT_SHOT_KEYS) {
        const before = shot[k];
        const after = coerceTextField(before);
        if (after !== before) {
          shot[k] = after;
          coerced.push(`${String(shot.id ?? '?')}.${k}`);
        }
      }
      // dialogue 同理：{text:{...}} 这类嵌套对象按同一规则展开
      if (shot.dialogue != null && typeof shot.dialogue === 'object' && !Array.isArray(shot.dialogue)) {
        const d = shot.dialogue as Record<string, unknown>;
        if (d.text != null && typeof d.text !== 'string') {
          const flat = flattenScalarish(d.text);
          if (flat !== '') {
            shot.dialogue = { ...d, text: flat };
            coerced.push(`${String(shot.id ?? '?')}.dialogue.text`);
          }
        }
      }
      return shot as unknown as DirectingBeat['shots'][number];
    }),
  }));
  // 2026-11-30 实测缺陷：非首 Beat 的四通道被 LLM 写在 beat 级、镜级全缺，G-schema/G-handoff 十条
  // critical；而 REPAIRABLE_KEYS 不含 continuity_handoff，修复器补出来的镜级对象会在 pickRepairable
  // 被丢弃——6 轮 repair 全空转。这里做确定性下移：beat 级四通道齐全时，投影给该 Beat 内缺镜级的
  // shot。只搬运模型已写下的原文，不合成新文案、不放宽门（与 #46 拍平 camera 对象同判据）。
  out.forEach((b, bi) => {
    if (bi === 0) return;
    const beatHandoff = (b as unknown as Record<string, unknown>).continuity_handoff;
    if (!isCompleteHandoff(beatHandoff)) return;
    const h = beatHandoff as Record<string, string>;
    const filled = { positions: h.positions, emotion: h.emotion, props: h.props, audio: h.audio };
    b.shots = b.shots.map((s) => {
      const shot = s as unknown as Record<string, unknown>;
      if (isCompleteHandoff(shot.continuity_handoff)) return s;
      projected.push(String(shot.id ?? '?'));
      return { ...shot, continuity_handoff: { ...filled } } as unknown as DirectingBeat['shots'][number];
    });
  });
  return { beats: out, coerced, projected };
}

const HANDOFF_KEYS = ['positions', 'emotion', 'props', 'audio'] as const;
function isCompleteHandoff(h: unknown): boolean {
  if (h == null || typeof h !== 'object' || Array.isArray(h)) return false;
  const o = h as Record<string, unknown>;
  return HANDOFF_KEYS.every((k) => typeof o[k] === 'string' && (o[k] as string).trim() !== '');
}

export async function orchestrateDirecting(
  input: DirectingInput,
  deps: DirectingDeps,
): Promise<DirectingOutcome> {
  const advisories: string[] = [];
  const trace: Array<{ name: string; ms: number }> = [];
  let corrections = 0;

  // R12（spec §5/§7）：已批准方案续跑入口——validateDirectingIr fail-fast（上游是根，不空手编故事）
  const resume = input.resumeStoryboard;
  const suppliedReferences = Array.isArray(input.references) ? input.references : [];
  // Explicit caller routing wins. A fresh script with no supplied assets is T2VA, not a reference workflow.
  const requestedStage: Stage | undefined = resume
    ? undefined
    : input.stage ?? (suppliedReferences.length === 0 ? 't2va' : undefined);
  if (resume && input.stage != null) advisories.push('stage_ignored_resume');
  // script 可选化（resume 可省）后，新鲜路径显式 fail-fast——S1 无剧本文本只会产出垃圾蓝图。
  // 局部变量固定窄化（input.script 的 property 窄化会被中间 await 调用打断）。
  let scriptText: string;
  if (!resume) {
    if (typeof input.script !== 'string') {
      throw new Error('directing 缺 script 文本：新鲜请求必填，续跑可省（resumeStoryboard）');
    }
    scriptText = input.script;
  } else {
    scriptText = '';
  }
  if (resume) {
    const resumeCheck = validateDirectingIr(resume);
    if (!resumeCheck.ok) throw new Error(`resumeStoryboard 校验失败: ${resumeCheck.missing.join('; ')}`);
    advisories.push('resume_approved_plan');
    // P1-1（A 路审查）：resume 与 await_user_approval 同传 → 忽略挂起（挂起只属新鲜请求，D-U7）——
    // 旧实现照挂 = 已带批准稿还等第二次批准，永久死锁。advisory 可观测。
    if (input.awaitUserApproval) advisories.push('await_user_approval_ignored_resume');
  }

  // S1/S2 产物提升到函数作用域：fresh 路径填充；resume 路径由 resumeStoryboard 承载（下方 ir 二选一装配）
  let scriptIr: ScriptIr | undefined;
  let bdOut: ReturnType<typeof parseBeatDirectorOutput> | undefined;
  let beats: DirectingBeat[] | undefined;

  if (!resume) {
    // ── S1 剧本分析（fail-fast，spec §8）──
    if (!deps.scriptAnalystRunner) throw new Error('scriptAnalystRunner 缺失——S1 不可跳过');
    const tS1 = performance.now();
    const scriptRaw = await deps.scriptAnalystRunner(buildScriptAnalystPrompt(scriptText));
    scriptIr = parseScriptIrOutput(scriptRaw);
    const scriptCheck = validateScriptIr(scriptIr);
    if (!scriptCheck.ok) throw new Error(`S1 ScriptIR 校验失败: ${scriptCheck.missing.join('; ')}`);
    trace.push({ name: 'script_analyst', ms: performance.now() - tS1 });

    // ── S2 Beat 导演 ──
    if (!deps.beatDirectorRunner) throw new Error('beatDirectorRunner 缺失——S2 不可跳过');
    const tS2 = performance.now();
    const beatsRaw = await deps.beatDirectorRunner(buildBeatDirectorPrompt(scriptIr, {
      requestedStage,
      references: suppliedReferences,
      sourceRequest: scriptText,
    }));
    bdOut = parseBeatDirectorOutput(beatsRaw);
    // 2026-11-26（缺陷 A/B #48）：S2 格式/别名类归一（purpose_tag 近义词、color_ids 结构展开）
    // 只记格式修复，不补语义字段；门该失败的仍失败，保持 #44 诚实判据。
    if (bdOut.normalizations?.length) {
      advisories.push(`s2_normalized:${bdOut.normalizations.slice(0, 8).join(',')}${bdOut.normalizations.length > 8 ? `…(+${bdOut.normalizations.length - 8})` : ''}`);
    }
    // 2026-11-26（缺陷 A/B #46）：S2 会「部分遵守」契约（同一 prompt 里 S1 字符串、S2/S3 对象），
    // 先做无损结构展开再进 IR——否则 G-cameramotion 只能看到字面量 "[object Object]"，
    // 既报 critical 又丢掉 movement 里的真实运动语汇。判定门不变。
    const normalized = normalizeS2Shots(bdOut.beats as DirectingBeat[]);
    beats = normalized.beats;
    if (requestedStage) {
      let clearedReferencePlans = 0;
      beats = beats.map((beat) => ({
        ...beat,
        shots: beat.shots.map((shot) => {
          if (requestedStage === 't2va') {
            clearedReferencePlans += shot.reference_plan?.length ?? 0;
            return { ...shot, stage: requestedStage, route_reason: 'Text-to-video requested; no reference assets are used.', reference_plan: [] };
          }
          return { ...shot, stage: requestedStage, route_reason: `User requested H3 stage ${requestedStage}.` };
        }),
      }));
      if (clearedReferencePlans > 0) advisories.push(`s2_reference_plan_cleared_for_t2va:${clearedReferencePlans}`);
    }
    if (normalized.coerced.length > 0) {
      advisories.push(`s2_field_coerced:${normalized.coerced.slice(0, 8).join(',')}${normalized.coerced.length > 8 ? `…(+${normalized.coerced.length - 8})` : ''}`);
    }
    if (normalized.projected.length > 0) {
      advisories.push(`s2_handoff_projected:${normalized.projected.slice(0, 8).join(',')}${normalized.projected.length > 8 ? `…(+${normalized.projected.length - 8})` : ''}`);
    }
    trace.push({ name: 'beat_director', ms: performance.now() - tS2 });
  }

  const sourceScriptHash = resume
    ? resume.meta.source_script_hash
    : createHash('sha256').update(scriptText).digest('hex');

  // 组装 DirectingIR（S3 填充 prompt，S4 填充 audit）
  // P1-5（A 路审查）：resume 深拷贝——浅拷贝与调用方共享 beats/shots 引用，S3/S5 的 Object.assign
  // 回填会突变调用方对象（同稿重跑携带脏状态）。structuredClone 断开全部共享。
  let ir: DirectingIr;
  if (resume) {
    ir = structuredClone(resume);
  } else {
    ir = {
      meta: {
        title: input.project ?? 'untitled',
        source_script_hash: sourceScriptHash,
        created_at: new Date().toISOString(),
        dialect: 'h3',
        director_schema_version: 1,
        rating: input.rating,
        original_rating: input.rating,
        strict_prompt_validation: false,
      },
      characters: scriptIr!.characters.map((c) => ({ ...c, appearance_lock: c.appearance_lock ?? '', wardrobe: c.wardrobe ?? '', notes: c.notes ?? '', four_view_refs: null })),
      locations: scriptIr!.locations,
      // R9（spec §5 S2 道具三态登记）：S2 台账按 id/name 合并覆盖；未登记道具保持空台账
      props: (() => {
        const merged: Array<{ id: string; name: string; state_by_beat: Record<string, string> }> = scriptIr!.props.map((p) => ({ ...p, state_by_beat: {} }));
        for (const sp of bdOut!.props ?? []) {
          const t = merged.find((m) => (sp.id != null && m.id === sp.id) || (sp.name != null && m.name === sp.name));
          if (t && typeof sp.state_by_beat === 'object' && sp.state_by_beat !== null) t.state_by_beat = { ...sp.state_by_beat };
          else if (!t) merged.push({ id: String(sp.id ?? sp.name ?? ''), name: String(sp.name ?? sp.id ?? ''), state_by_beat: typeof sp.state_by_beat === 'object' && sp.state_by_beat !== null ? { ...sp.state_by_beat } : {} });
        }
        return merged;
      })(),
      // P1-2（A 路审查）：S2 幻觉 prompt 不得击穿 R13 skip——新鲜装配只接受蓝图层字段，
      // prompt/audit 一律剥除（只能由编排内 S3/S4 生产），否则 LLM 幻觉稿会当「已批准稿」跳过 S3/S4/S5 且 quality=passed。
      beats: (beats as DirectingIr['beats']).map((b) => ({
        ...b,
        shots: b.shots.map((s) => {
          const { prompt: _stripPrompt, audit: _stripAudit, ...rest } = s as unknown as Record<string, unknown>;
          return rest as unknown as DirectingBeat['shots'][number];
        }),
      })),
      continuity_ledger: [],
    };

    // R8（spec §4 meta：N4/N5/N6「S1/S2 产出」）：S2 meta 合并进 DirectingIR.meta（resume 的 meta 已含 S2 产出）
    if (bdOut?.meta) {
      if (typeof bdOut.meta.climax_segment === 'string' && bdOut.meta.climax_segment.trim() !== '') {
        ir.meta.climax_segment = bdOut.meta.climax_segment;
      }
      if (Array.isArray(bdOut.meta.sound_events)) {
        ir.meta.sound_events = bdOut.meta.sound_events.filter((s): s is string => typeof s === 'string');
      }
      if (typeof bdOut.meta.audiovisual_signature === 'object' && bdOut.meta.audiovisual_signature !== null && !Array.isArray(bdOut.meta.audiovisual_signature)) {
        ir.meta.audiovisual_signature = bdOut.meta.audiovisual_signature;
      }
      if (bdOut.meta.world_anchors === null || (typeof bdOut.meta.world_anchors === 'object' && !Array.isArray(bdOut.meta.world_anchors))) {
        ir.meta.world_anchors = (bdOut.meta.world_anchors as Record<string, string> | null) ?? null;
      }
    }
  }

  // D-U7：await_user_approval → S2 后挂起
  // P2-4b（对抗审查）：resume 时对账 source_script_hash——调用方换了剧本仍沿用已批准方案
  // （S1/S2 已跳过，IR 反映的是旧剧本），scriptText 逐字对账不得拿新剧本对旧稿
  // （会误触发 G-dialogue 修复链白烧 LLM）；advisory 可观测，不阻塞续跑。
  const scriptTextForGates: string | undefined = input.script;
  if (resume && typeof input.script === 'string' && input.script.trim() !== '') {
    const suppliedHash = createHash('sha256').update(input.script).digest('hex');
    if (suppliedHash !== resume.meta.source_script_hash) {
      return {
        ok: false, status: 'completed', quality: 'failed', storyboard: ir,
        gates: [{ rule: 'resume_script_mismatch', severity: 'critical', source: 'directing/resume',
          detail: `input 剧本与已批准方案 source_script_hash 不一致（${suppliedHash} ≠ ${resume.meta.source_script_hash}）；请重新分析剧本，禁止跳过对白逐字对账` }],
        advisories, corrections: 0, loopExhausted: false, trace,
      };
    }
  }
  // P1-1（A 路审查）：挂起只属新鲜请求——resume 已带批准稿，再挂起 = 永久死锁
  if (input.awaitUserApproval && !resume) {
    if (deps.emit) deps.emit(ir);
    return {
      ok: true, status: 'awaiting_approval', quality: 'degraded',
      storyboard: ir, gates: [], advisories, corrections: 0, loopExhausted: false, trace,
    };
  }

  // H3 D3: bind role requests only to caller-supplied reference records. Missing / ambiguous
  // references remain visible as critical gates; no placeholder paths or assets are created.
  const referencePlan = planSuppliedH3References(ir, Array.isArray(input.references) ? input.references : []);
  const referenceGates = referencePlan.gaps.map((gap) => ({
    rule: 'G-reference-binding', severity: 'critical', detail: gap, source: 'directing/check',
  }));
  const gatesForShot = (gates: Array<{ rule: string; severity: string; detail: string; source: string }>, shotId: string) => [
    ...gates,
    ...referenceGates.filter((gate) => mentionsId(gate.detail, shotId)),
  ];
  advisories.push(...referencePlan.gaps.map((gap) => `reference_unbound:${gap}`));

  // ── S3 逐镜成文 + S4 双轨审核 + S5 修复 ──
  const tLoop = performance.now();
  let writerFailures = 0;
  let allGates: Array<{ rule: string; severity: string; detail: string; source: string }> = [];
  const compiledGates: Array<{ rule: string; severity: string; detail: string; source: string }> = [];
  // envelope 投影用最近一次审计裁决（R10：修复触发改用镜内局部变量，杜绝跨镜泄漏）
  let lastAuditorResult: { verdict: string; findings: Array<{ severity: string; dimension: string; problem: string; requiredFix: string }> } | undefined;
  let lastAuditorShotId: string | undefined; // P2#2（A 路审查）：投影标注来源镜——R13 跳过镜不再滞留前镜裁决
  // P0-1（A 路审查）：按镜修复预算台账——终局耗尽判定用（镜烧满 2 轮仍被门点名 → loop_exhausted）
  const repairStats = new Map<string, { beatId: string; rounds: number }>();

  for (const beat of ir.beats) {
    for (const shot of beat.shots) {
      // R13（增量语义）：续跑只重写空 prompt 镜或违规镜——已批准稿保留（S4/S5 一并跳过）
      if (shot.prompt != null) {
        const preGates = gatesForShot(checkDirectingIr(ir, { strict: ir.meta.strict_prompt_validation === true, scriptText: scriptTextForGates }), shot.id);
        const violated = preGates.some(
          (g) => (g.severity === 'critical' || g.severity === 'important') && (mentionsId(g.detail, shot.id) || mentionsId(g.detail, beat.id)),
        );
        if (!violated) continue;
      }

      // S3 成文（单镜失败 → prompt:null 不阻塞，spec §8）
      try {
        if (!deps.shotWriterRunner) throw new Error('shotWriterRunner 缺失');
        const raw = await deps.shotWriterRunner(
          buildShotWriterPrompt(beat, ir.characters, ir.locations),
        );
        const content = parseShotWriterOutput(raw);
        // P1-3（A 路审查）：who 三态矛盾（契约 who:"S1" / S2 用名 / S2 缺省 null）使 who 匹配脆弱——
        // 三级对齐：who 精确匹配 → 产出数=镜数按序对齐 → 单产出直取；仍不中 = 显式失败
        //（advisory + prompt:null + writerFailures，quality 降级），不再静默丢弃且台账照登 prompt_v1 撒谎。
        const idx = beat.shots.indexOf(shot);
        let match: Record<string, unknown> | undefined = content.find(
          (c: Record<string, unknown>) => typeof c.who === 'string' && c.who !== '' && shot.who != null && c.who === shot.who,
        );
        if (!match && content.length === beat.shots.length && beat.shots.length > 1) match = content[idx];
        if (!match && content.length === 1) match = content[0];
        if (match && typeof match === 'object') {
          Object.assign(shot, match);
          // R11（spec §5/§7 版本登记）：S3 产出登记进 continuity_ledger（版本/上游设计 hash）
          ir.continuity_ledger.push({
            check: 'shot_prompt_version',
            beat_span: shot.id,
            status: 'ok',
            note: `prompt_v1 @ ${sourceScriptHash.slice(0, 8)}`,
          });
        } else {
          advisories.push(`shot_writer_unmatched:${shot.id}:产出 ${content.length} 项无法对齐本镜（who=${String(shot.who ?? '')}）`);
          shot.prompt = null;
          writerFailures++;
        }
      } catch (e) {
        if (e instanceof CallerCancelledError) throw e; // P2-5：取消不得被吞成 advisory（zombie 防线）
        advisories.push(`shot_writer_failed:${shot.id}:${(e as Error).message.slice(0, 120)}`);
        shot.prompt = null;
        writerFailures++;
      }

      // S4 机器门（R4：scriptText 逐字对账面接线）
      const gates = gatesForShot(checkDirectingIr(ir, { strict: ir.meta.strict_prompt_validation === true, scriptText: scriptTextForGates }), shot.id);
      allGates = gates;

      // S4 deterministic machine gates always run. The optional LLM continuity review follows common judgeMode.
      let shotAuditor: { verdict: string; findings: Array<{ severity: string; dimension: string; problem: string; requiredFix: string }> } | undefined;
      if (input.judgeMode === 'off') {
        // Prompt authoring has no rendered clip; off must not ask a model to judge missing render evidence.
        shot.audit = { gates, findings: [], verdict: 'skipped' };
      } else {
        try {
          if (!deps.auditorRunner) throw new Error('auditorRunner 缺失');
          const gateTexts = gates.filter((g) => g.severity === 'critical' || g.severity === 'important').map((g) => `${g.rule}(${g.severity}): ${g.detail}`);
          const auditRaw = await deps.auditorRunner(
            buildContinuityAuditorPrompt(ir, gateTexts),
          );
          const audit = parseContinuityAuditorOutput(auditRaw);
          shotAuditor = audit;
          lastAuditorResult = audit;
          lastAuditorShotId = shot.id;
          shot.audit = { gates, findings: audit.findings, verdict: audit.verdict };
        } catch (e) {
          if (e instanceof CallerCancelledError) throw e; // P2-5：取消不得被吞成 advisory（zombie 防线）
          advisories.push(`auditor_skipped:${shot.id}:${(e as Error).message.slice(0, 120)}`);
        }
      }

      // S5 修复（R10，spec §5「仅受影响镜头」/§7「复审 → ≤2 轮/镜」）：
      // P0-1（A 路审查）修正三处失真：① 预算按镜计数（旧实现全局共 2 次、每镜至多 1 次）；
      // ② 每轮修复后机器门复审（确定性零成本）——门未清才进下一轮（LLM 复审仍属 S4 每镜一次）；
      // ③ 耗尽判定移到终局门（下方 loopExhausted）：烧满 2 轮仍被 critical/important 点名 →
      //    loop_exhausted（ok=false），不再出现「单镜 1 次 < 全局预算 2 → 修不掉的 critical 以 ok=true 放行」。
      const shotAffected = (gs: Array<{ rule: string; severity: string; detail: string; source: string }>) =>
        gs.some(
          (g) =>
            (g.severity === 'critical' || g.severity === 'important') &&
            (mentionsId(g.detail, shot.id) || mentionsId(g.detail, beat.id)),
        );
      let shotGates = gates;
      let shotRounds = 0;
      let needsRevision = shotAuditor?.verdict === 'needs_revision';
      while ((shotAffected(shotGates) || needsRevision) && deps.repairerRunner && shotRounds < SHOTS_PER_REPAIR) {
        shotRounds++;
        corrections++;
        const gateViolations = shotGates
          .filter((g) => (g.severity === 'critical' || g.severity === 'important') && (mentionsId(g.detail, shot.id) || mentionsId(g.detail, beat.id)))
          .map((g) => `${g.rule}(${g.severity}): ${g.detail}`);
        const auditorFixes = (shotAuditor?.findings ?? []).map((f) => `[${f.severity}] ${f.requiredFix}`);
        try {
          const repairRaw = await deps.repairerRunner(
            buildRepairerPrompt(shot, gateViolations, auditorFixes),
          );
          const repaired = parseRepairerOutput(repairRaw);
          Object.assign(shot, pickRepairable(repaired as unknown as Record<string, unknown>, shot));
          // R11（spec §5/§7 版本登记）：S5 产出登记进 continuity_ledger
          ir.continuity_ledger.push({
            check: 'shot_prompt_version',
            beat_span: shot.id,
            status: 'repaired',
            note: `prompt_v2+ repair @ ${sourceScriptHash.slice(0, 8)}（gates: ${gateViolations.map((g) => g.split('(')[0]).join(',') || 'auditor'}）`,
          });
        } catch (e) {
          if (e instanceof CallerCancelledError) throw e; // P2-5：取消不得被吞成 advisory（zombie 防线）
          advisories.push(`repair_failed:${shot.id}:${(e as Error).message.slice(0, 120)}`);
          // 2026-11-26（缺陷 A/B #44）：修复链断裂等同「预算耗尽」——旧实现 break 时 shotRounds 停在 1，
          // 下方 loopExhausted 判据（rounds >= SHOTS_PER_REPAIR）永远不成立，终局把未清的 critical 当通过。
          // 记满预算，让耗尽语义覆盖「修不动」与「修不了」两种不收敛。
          shotRounds = SHOTS_PER_REPAIR;
          break;
        }
        // 复审（机器门，确定性零成本）：整 IR 重算后只看本镜是否仍被点名；审计裁决本轮已消费
        shotGates = gatesForShot(checkDirectingIr(ir, { strict: ir.meta.strict_prompt_validation === true, scriptText: scriptTextForGates }), shot.id);
        needsRevision = false;
        if (!shotAffected(shotGates)) break;
      }
      repairStats.set(shot.id, { beatId: beat.id, rounds: shotRounds });
    }
  }
  trace.push({ name: 'shot_loop', ms: performance.now() - tLoop });

  // ── dialect 编译（spec §3：DirectingIR → dialect → 官方格式文本）──
  // S3 填充 H3Shot 兼容内容字段 → compileH3 逐镜编译为分 stage 官方格式
  // R2（spec §6.1②）：speaker ID 源 = characters[].id 逐镜注入（编译作用域只见单镜，
  // 跨镜稳定 ID 不能靠 collectSpeakerIds 重推导）；身份短语 = character.name（官方格式
  // `Name (S1) says:`，名称缺失回退 appearance_lock，再回退原 who/缺省 The speaker）。
  const charById = new Map(ir.characters.map((c) => [c.id, c]));
  for (const beat of ir.beats) {
    for (const shot of beat.shots) {
      // P2-4a（对抗审查）：编译循环不得覆盖已批准/已修复稿——prompt 非空的镜文本已定稿
      // （S5 修复产物可能已是 prompt_v2+，确定性重编译会静默回退修复），原样保留。
      if (shot.prompt != null) continue;
      try {
        const dialogueText =
          typeof shot.dialogue === 'string' ? shot.dialogue : (shot.dialogue?.text ?? '');
        const hasDialogue = dialogueText.trim() !== '';
        let label = shot.who;
        let speakerIds: Map<string, string> | undefined;
        if (hasDialogue) {
          const speakerId = shot.direction?.dialogue?.speaker_id ?? shot.who;
          const speakerChar = speakerId != null ? charById.get(speakerId) : undefined;
          if (speakerChar) {
            label = speakerChar.name || speakerChar.appearance_lock || speakerChar.id;
            speakerIds = new Map([[label, speakerChar.id]]);
          }
          // speaker 不在 characters（G-dialogue-official 会另记 critical）：保持原 who，缺省分配
        }
        const shotBindings = referencePlan.bindings.filter((binding) => binding.shot_id === shot.id);
        const referenceCues = shotBindings
          .filter((binding) => ['composition_picture', 'motion_video', 'audio_reference'].includes(binding.role))
          .map((binding) => {
            const instruction = binding.role === 'composition_picture'
              ? 'frame/composition anchor only, not a reusable subject identity'
              : binding.role === 'motion_video'
                ? 'whole-video structure, editing, or continuation reference'
                : 'explicit source audio/signal reference only';
            const mediaLabel = binding.h3_label ?? `${binding.mediaKind === 'picture' ? 'Picture' : binding.mediaKind === 'video' ? 'Video' : 'Audio'} ${binding.index + 1}`;
            const tag = `<${mediaLabel}>`;
            return `${tag} is the ${instruction} for ${binding.target}`;
          });
        const what = [shot.what, ...(referenceCues.length > 0 ? [`Reference guidance: ${referenceCues.join('; ')}.`] : [])]
          .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
          .join(' ');
        const h3Input = {
          duration_seconds: shot.duration_seconds,
          shots: [{
            what,
            who: label,
            duration: shot.duration_seconds,
            camera: shot.camera,
            action: shot.action,
            micro: shot.micro,
            carry: shot.carry,
            ambient: shot.ambient,
            dialogue: shot.dialogue,
          }],
          // D3: pass only real supplied picture/video/audio records into the H3 compiler.
          // Semantic IR labels may fill a missing picture subject label only when an exact binding
          // was verified; asset locators are always the caller's original values.
          references: shotBindings
            .filter((binding) => binding.mediaKind === 'picture')
            .map((binding) => {
              const picture = binding.media as Reference;
              const semanticBinding = binding.role !== 'composition_picture' ? binding : undefined;
              const character = semanticBinding?.role === 'identity_subject' ? charById.get(semanticBinding.target) : undefined;
              const location = semanticBinding?.role === 'location_subject' ? ir.locations.find((item) => item.id === semanticBinding.target) : undefined;
              const prop = semanticBinding?.role === 'prop_subject' ? ir.props.find((item) => item.id === semanticBinding.target) : undefined;
              return {
                ...picture,
                who: picture.who ?? (semanticBinding ? character?.name || character?.id || location?.name || prop?.name || semanticBinding.target : null),
                ...(picture.description || (!character?.appearance_lock && !location?.spatial_landmarks) ? {} : {
                  description: character?.appearance_lock ?? location?.spatial_landmarks,
                }),
              };
            }),
          videos: shotBindings.filter((binding) => binding.mediaKind === 'video').map((binding) => binding.media as VideoReference),
          audios: shotBindings.filter((binding) => binding.mediaKind === 'audio').map((binding) => binding.media as AudioReference),
        };
        const compiled = compileDirectingShot(h3Input, { stage: shot.stage, speakerIds });
        // R6（spec §6 rules-h3 复用落位）：逐镜接现行文本审计——cut 语法/信息增量/字段结构/对白标记
        try {
          // #51（2026-11-26 真实出稿诊断）：H3 官方 [4,15]s 约束的是**整片**，而这里逐镜编译
          // 单镜时长由 purpose_tag 区间决定（insert 0.5-2s、action 0.4-1.5s），把单镜时长当整片
          // 送进 audit 必然产生「duration_seconds must be between 4 and 15」误报。
          // fragment:true 只放宽时长口径；转场/信息增量/声景/结构闸门全部保留。
          const textGates = auditH3Full(
            compiled.text,
            { stage: shot.stage, duration: shot.duration_seconds, shotCount: 1, fragment: true },
            h3Input.references,
          );
          for (const g of textGates) {
            compiledGates.push({
              rule: String((g as { rule?: string }).rule ?? 'h3_audit'),
              severity: String((g as { severity?: string }).severity ?? 'critical'),
              detail: `shots[${shot.id}] ${String((g as { detail?: string }).detail ?? '')}`,
              source: 'directing/h3-audit',
            });
          }
        } catch (e) {
          advisories.push(`h3_audit_failed:${shot.id}:${(e as Error).message.slice(0, 120)}`);
        }
        // R7（spec §6 G-budget）：官方 tokenizer 精确计数（现行机制复用）+ token_count 落值
        try {
          const budget = buildH3Budget(shot.stage, compiled.text, h3Input.references as never[]);
          if (budget.over) {
            compiledGates.push({
              rule: 'G-budget',
              severity: 'critical',
              detail: `shots[${shot.id}] 超预算: text_tokens=${budget.textTokens} effective_cap=${budget.effectiveCap} char=${budget.charCount}/${budget.charLimit}${budget.tokenOver ? ' (token_over)' : ''}${budget.charOver ? ' (char_over)' : ''}`,
              source: 'directing/budget', // P2#1（A 路审查）：来源归因修正（旧值 directing/check 误导）
            });
          }
          shot.prompt = { text: compiled.text, token_count: budget.textTokens };
        } catch (e) {
          advisories.push(`budget_failed:${shot.id}:${(e as Error).message.slice(0, 120)}`);
          shot.prompt = { text: compiled.text, token_count: 0 };
        }
      } catch (e) {
        if (e instanceof CallerCancelledError) throw e; // P2-5：取消不得被吞成 advisory（zombie 防线）
        advisories.push(`compile_failed:${shot.id}:${(e as Error).message.slice(0, 120)}`);
        shot.prompt = null;
      }
    }
  }

  // 最终机器门（全工程）+ 编译步产物门（R6/R7）合并
  allGates = [
    ...checkDirectingIr(ir, { strict: ir.meta.strict_prompt_validation === true, scriptText: scriptTextForGates }),
    ...referenceGates,
    ...compiledGates,
  ];
  const hasCritical = allGates.some((g) => g.severity === 'critical');
  // S5 耗尽语义（spec §7，P0-1 重构）：按镜预算烧满 2 轮的镜，在终局门（含 R6/R7 编译步门）
  // 仍被 critical/important 点名 → loop_exhausted（storyboard 仍是有效 JSON，next_action=manual）
  const exhaustedShots = [...repairStats.entries()].filter(([, s]) => s.rounds >= SHOTS_PER_REPAIR);
  const loopExhausted =
    exhaustedShots.length > 0 &&
    exhaustedShots.some(([id, s]) =>
      allGates.some(
        (g) =>
          (g.severity === 'critical' || g.severity === 'important') &&
          (mentionsId(g.detail, id) || mentionsId(g.detail, s.beatId)),
      ),
    );
  if (loopExhausted) advisories.push('loop_exhausted:true');
  // ok=false 仅在修复耗尽（闭环无法收敛）；部分失败（S3 单镜/S4 降级）→ ok=true + quality=degraded
  //
  // 2026-11-26（真实出稿缺陷 A/B #44）：旧判定 `ok = !loopExhausted` 只看「烧满 2 轮」的镜——
  // 修复调用本身抛错（repair_failed）时 shotRounds 停在 1 < SHOTS_PER_REPAIR，永不耗尽，
  // 于是 25 个 critical 门一个没清仍 ok=true、audit.passed=true（谎报通过）。
  // 收敛判据必须回到「终局是否还有 critical 未清」，而不是「有没有烧完预算」：
  //   - 无 critical          → 通过（哪怕烧过预算、有过 degraded 级 advisory）
  //   - 有 critical 且耗尽  → 不收敛（manual）
  //   - 有 critical 未耗尽  → 修复链断了（repair_failed / runner 缺失）同样不收敛（manual）
  const ok = !hasCritical;
  const quality: DirectingOutcome['quality'] =
    hasCritical || corrections > 0 || writerFailures > 0 ? 'degraded' : 'passed';

  // 工程落盘
  if (deps.emit) deps.emit(ir);

  return {
    ok,
    status: 'completed',
    quality,
    storyboard: ir,
    gates: allGates,
    advisories,
    corrections,
    loopExhausted,
    ...(lastAuditorResult !== undefined ? { auditor: { ...lastAuditorResult, shot_id: lastAuditorShotId } } : {}),
    trace,
  };
}
