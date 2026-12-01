/**
 * MiniMax-H3 pack: owns H3-specific prompt authoring, scenario compilation,
 * directing control flow, review/repair, and engineering artifact projection.
 * Shared shell code only selects this pack and projects its PackOutcome.
 * All H3 roles deny catalog_search and use the canonical pack skill for deterministic anchor validation.
 */
import type {
  ModelPack, PackInput, PackDeps, PackOutcome, AgentTeam, DataBlock, RoleContext,
} from '../../kernel/pack/types.js';
import type { StageResult } from '../../kernel/stage/types.js';
import type { Severity, Target } from '../../kernel/types.js';
import { PURPOSE_TAGS as H3_PURPOSE_TAGS, STAGES as H3_STAGES } from './dialect/ir-schema.js';
import type { DirectingIr, Stage } from './dialect/ir-schema.js';
import { getDialect } from '../../kernel/dialect/registry.js';
import { orchestrateDirecting } from './pipeline/index.js';
import type { DirectingDeps, DirectingInput } from './pipeline/index.js';
import { readFile } from 'node:fs/promises';
import { isAbsolute, basename } from 'node:path';
import { createHopLog } from '../../kernel/team/hop-log.js';

// 副作用：确保 h3 方言已注册
import './dialect/index.js';
// 知识层访问器（§8.2：工具层经它取 tokenizer，不 import pack 内部）
import { h3Knowledge } from './knowledge/spec.js';
import { assertH3Resources } from './knowledge/resources.js';

// H3-specific role personas
import {
  SCRIPT_ANALYST_PERSONA, BEAT_DIRECTOR_PERSONA, SHOT_WRITER_PERSONA,
  CONTINUITY_AUDITOR_PERSONA, REPAIRER_PERSONA,
} from './agents/prompts.js';
import { h3EvidenceSpec } from './evidence.js';
// 副作用：注册 h3 的 intent 形态（legacy），kernel 只按 id 查表
import './agents/author/spec.js';
// §14.1 skill-B：import 即注册（registerPackSkill 副作用），供 grants 解析时按 ref 取正文。
import { H3_ANCHOR_VALIDATION_REF } from './skills/S-h3-anchor-validation.js';
// Register role-local skill entities for registry/validation discovery.
import './agents/script-analyst/skill.js';
import './agents/beat-director/skill.js';
import './agents/writer/skill.js';
import './agents/continuity-auditor/skill.js';
import './agents/repairer/skill.js';

const schema = (name: string, json: Record<string, unknown>) => ({ name, json });
const h3Severity = (value: string): Severity => value === 'critical' || value === 'minor' || value === 'important' ? value : 'important';
const object = (properties: Record<string, unknown>, required: string[], additionalProperties: boolean = false) => ({
  type: 'object', properties, required, additionalProperties,
});
const string = { type: 'string' };
const stringArray = { type: 'array', items: string };
const shotWriterFields = {
  what: string, who: { anyOf: [string, { type: 'null' }] }, duration_seconds: { type: 'number' },
  camera: string, action: string, micro: string, carry: string, ambient: string,
  dialogue: { anyOf: [string, object({ text: string, language: string, voiceover: { type: 'boolean' }, continues_across_cut: { type: 'boolean' }, truncated: { type: 'boolean' } }, ['text']), { type: 'null' }] },
};
const scriptIrSchema = object({
  characters: { type: 'array', items: object({ id: string, name: string, appearance_lock: string, wardrobe: string, notes: string }, ['id', 'name', 'appearance_lock']) },
  locations: { type: 'array', items: object({ id: string, name: string, spatial_landmarks: string }, ['id', 'name', 'spatial_landmarks']) },
  props: { type: 'array', items: object({ id: string, name: string }, ['id', 'name']) },
  info_cuts: { type: 'array', items: object({ beat_hint: string, change: string }, ['beat_hint', 'change']) },
}, ['characters', 'locations', 'props', 'info_cuts']);
const beatDirectorSchema = object({
  beats: { type: 'array', items: object({
    id: string, purpose: string, creative_intent: object({ state_before: string, trigger: string, state_after: string, audience_takeaway: string }, ['state_before', 'trigger', 'state_after', 'audience_takeaway']),
    location_id: string, character_ids: stringArray,
    shots: { type: 'array', items: object({
      id: string, purpose_tag: { enum: ['dialogue', 'mixed', 'action', 'establish', 'insert', 'reaction'] }, time: string,
      duration_seconds: { type: 'number' }, who: { anyOf: [string, { type: 'null' }] }, shot_size: string, camera: string,
      action: string, micro: string, carry: string, ambient: string, what: string, sound: string,
      stage: { enum: ['t2va', 'i2va', 'fl2va', 'l2va', 'ref2va'] }, route_reason: string,
      shot_intent: object({ new_information: string, narrative_subject: string, contains_reaction: { type: 'boolean' } }, ['new_information', 'narrative_subject', 'contains_reaction']),
      reference_plan: { type: 'array', items: object({ role: { enum: ['identity_subject', 'location_subject', 'prop_subject', 'composition_picture', 'motion_video', 'audio_reference'] }, target: string, h3_label: string }, ['role', 'target', 'h3_label']) },
      direction: object({ performance: string, staging: string, cinematography: string, dialogue: { anyOf: [object({ speaker_id: string, line: string, addressee_id: { anyOf: [string, { type: 'null' }] } }, ['speaker_id', 'line', 'addressee_id']), { type: 'null' }] }, micro_performance: string }, ['performance', 'staging', 'cinematography', 'dialogue', 'micro_performance']),
      continuity_handoff: object({ positions: string, emotion: string, props: string, audio: string }, ['positions', 'emotion', 'props', 'audio']),
    }, ['id', 'purpose_tag', 'time', 'duration_seconds', 'shot_size', 'camera', 'what', 'sound', 'stage', 'route_reason', 'shot_intent', 'reference_plan', 'direction', 'continuity_handoff']) },
  }, ['id', 'purpose', 'creative_intent', 'location_id', 'character_ids', 'shots']) },
  meta: object({ climax_segment: string, sound_events: stringArray, audiovisual_signature: { type: 'object' }, world_anchors: { type: 'object' } }, ['sound_events']),
  props: { type: 'array', items: object({ id: string, name: string, state_by_beat: { type: 'object', additionalProperties: string } }, ['id', 'name', 'state_by_beat']) },
}, ['beats', 'meta', 'props']);
const writerSchema = object({
  shots: { type: 'array', items: object(shotWriterFields, ['what', 'who', 'duration_seconds', 'camera', 'action', 'micro', 'carry', 'ambient', 'dialogue']) },
}, ['shots']);
const continuityAuditSchema = object({
  verdict: { enum: ['pass', 'needs_revision'] },
  findings: { type: 'array', items: object({ severity: { enum: ['critical', 'major', 'minor'] }, dimension: string, problem: string, requiredFix: string }, ['severity', 'dimension', 'problem', 'requiredFix']) },
}, ['verdict', 'findings']);
const repairSchema = object({ ...shotWriterFields, purpose_tag: { enum: H3_PURPOSE_TAGS } }, ['what', 'who', 'duration_seconds', 'camera', 'action', 'micro', 'carry', 'ambient', 'dialogue']);
const inputBlocks = (ctx: RoleContext): readonly DataBlock[] => [{ tag: 'input', body: ctx.input }];
const anchorSkill = {
  kind: 'pack-skill' as const,
  // §14.3 载体决策：skill 正文是 `.ts` 字符串常量（`tsc` 编译进 dist），不是 `.md`。
  // ref 指向已注册的 pack-root skill。
  ref: H3_ANCHOR_VALIDATION_REF,
  scope: 'pack' as const,
  declaredBy: 'h3',
  inject: 'lazy' as const,
  summary: 'H3 身份/空间锚点确定性校验（替代 catalog_search）',
  reason: '裁定二：catalog 是 Anima 词表，h3 不用；锚点校验为确定性逻辑',
};

/** H3 baseline five-role directing team (see role-design adjudication). */
export const h3Team: AgentTeam = {
  roles: {
    'script-analyst': {
      id: 'script-analyst',
      name: 'pm-script-analyst',
      persona: SCRIPT_ANALYST_PERSONA,
      outputSchema: schema('ScriptIr', scriptIrSchema),
      blocks: inputBlocks,
      rules: ['不调用任何工具；身份/空间锁 fail-fast'],
      tools: [],
      skills: [anchorSkill],
    },
    'beat-director': {
      id: 'beat-director',
      name: 'pm-beat-director',
      persona: BEAT_DIRECTOR_PERSONA,
      outputSchema: schema('BeatDirectorOutput', beatDirectorSchema),
      blocks: inputBlocks,
      rules: ['双锚点铁律；180° 轴线；sound_events 12 槽'],
      skills: [anchorSkill],
    },
    writer: {
      id: 'writer',
      name: 'pm-shot-writer',
      persona: SHOT_WRITER_PERSONA,
      outputSchema: schema('ShotWriterOutput', writerSchema),
      blocks: inputBlocks,
      rules: ['编译职位非第二导演；官方对白 6 硬约束；运镜三维语法'],
      skills: [anchorSkill],
    },
    'continuity-auditor': {
      id: 'continuity-auditor',
      name: 'pm-continuity-auditor',
      persona: CONTINUITY_AUDITOR_PERSONA,
      outputSchema: schema('ContinuityAuditResult', continuityAuditSchema),
      blocks: inputBlocks,
      rules: ['QC 八维 + P0/P1/P2；收 machineGates 数据块；每镜必跑'],
      skills: [anchorSkill],
    },
    repairer: {
      id: 'repairer',
      name: 'pm-shot-repairer',
      persona: REPAIRER_PERSONA,
      outputSchema: schema('RepairDraft', repairSchema),
      blocks: inputBlocks,
      rules: ['仅修白名单 prompt 字段；purpose_tag 无效或与语义/时长冲突时可作语义校正，随后按原 DURATION_RANGES 复审；mentionsId 词边界；每镜最多 2 轮'],
      skills: [anchorSkill],
    },
  },
};

export type H3Result = DirectingIr | Record<string, unknown>;

function stagePackOutcome(stage: StageResult): PackOutcome<H3Result> {
  const status = stage.ok ? 'completed' : 'failed';
  return {
    ok: stage.ok,
    result: stage.result,
    authorRecord: {
      stage,
      topLevel: { status },
      repairRounds: 0,
      enrich: 0,
    },
    status,
    gates: stage.gates.map((gate) => ({ ...gate, source: gate.source ?? 'packs/h3', target: 'h3' as const })),
    advisories: stage.advisories,
    trace: stage.trace?.stages ?? [],
  };
}

function engineeringFiles(ir: DirectingIr): Readonly<Record<string, string>> {
  const newline = String.fromCharCode(10);
  const files: Record<string, string> = {
    'storyboard.json': `${JSON.stringify(ir, null, 2)}${newline}`,
    'continuity-ledger.json': `${JSON.stringify(ir.continuity_ledger, null, 2)}${newline}`,
  };
  for (const beat of ir.beats) {
    for (const shot of beat.shots) {
      if (!shot.prompt?.text || !/^[A-Za-z0-9_-]+$/.test(shot.id)) continue;
      files[`prompts/${shot.id}.txt`] = `${shot.prompt.text}${newline}`;
    }
  }
  return files;
}

function failedPackOutcome(rule: string, detail: string): PackOutcome<H3Result> {
  return stagePackOutcome({
    ok: false,
    result: {},
    gates: [{ rule, target: 'h3', severity: 'critical', detail, source: 'packs/h3' }],
    advisories: [],
    assumptions: [],
    targetSlotHint: 't2v.prompt',
  });
}

async function runDialectInput(input: PackInput, deps: PackDeps): Promise<PackOutcome<H3Result>> {
  const runStage = deps.author?.runStage;
  if (!runStage) return failedPackOutcome('author_stage_unavailable', 'H3 scenario/shots input requires the host author.runStage service');
  const options = input.options ?? {};
  const references = input.references
    ?? (Array.isArray(options.references) ? options.references : undefined)
    ?? (Array.isArray(input.formFields?.references) ? input.formFields.references : undefined);
  const formFields = {
    ...(input.formFields ?? {}),
    ...(input.outputLang ? { output_lang: input.outputLang } : {}),
    ...(references !== undefined ? { references } : {}),
  };
  try {
    const stage = await runStage({
      target: 'h3',
      ...(input.shots !== undefined ? { shots: input.shots } : {}),
      ...(input.scenarioId !== undefined ? { scenarioId: input.scenarioId } : {}),
      ...(input.stage !== undefined ? { stage: input.stage } : {}),
      formFields,
      auditOnly: false,
      judge: input.judgeMode ?? 'fast',
      originalIntent: input.input ?? input.script ?? '',
      ...(input.rating !== undefined ? { declaredRating: input.rating } : {}),
    }, h3Pack.dialect);
    return stagePackOutcome(stage);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return failedPackOutcome('h3_dialect_failed', detail);
  }
}

async function resolveH3ScriptSource(source: string): Promise<{ text?: string; error?: string }> {
  const candidate = source.trim();
  const pathLike = isAbsolute(candidate)
    || /^[A-Za-z]:[\\/]/.test(candidate)
    || candidate.startsWith('./')
    || candidate.startsWith('../')
    || /[\\/]/.test(candidate)
    || /\.(?:txt|md|markdown)$/i.test(candidate);
  const fileExtensionPath = ['.txt', '.md', '.markdown'].some((suffix) => candidate.toLowerCase().endsWith(suffix));
  if (!pathLike && !fileExtensionPath) return { text: source };
  try {
    return { text: await readFile(candidate, 'utf8') };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { error: `Unable to read H3 script file "${candidate}": ${detail}` };
  }
}

const h3Pack: ModelPack<H3Result> = {
  id: 'h3',
  label: 'MiniMax-H3 视频提示词',
  status: 'ready',
  assertReady() {
    const check = assertH3Resources();
    if (!check.ok) throw new Error(`h3 pack resource check failed: ${check.reason}`);
  },
  get dialect() {
    const d = getDialect('h3' as Target);
    if (!d) throw new Error('h3 方言未注册：pack 导入应触发副作用注册');
    return d;
  },
  agents: h3Team,

  /**
   * 评审证据规格（§5.3 / §7：证据适配器归 pack，kernel 只装配）。
   * h3 的 rubric 声明 `evidenceTools: ['tokenizer','aesthetics']`，
   * tokenizer 适配器由 `src/packs/h3/evidence.ts` 提供。
   */
  evidenceSpec: h3EvidenceSpec,

  /**
   * 知识层访问器（§5.3 / §8.2）：h3 只有官方 tokenizer（token 预算权威口径），
   * 没有 tag 词表——`catalog` / `build` / `relations` 留空，工具层据此报可读错误。
   */
  knowledge: h3Knowledge,

  async run(input: PackInput, deps: PackDeps): Promise<PackOutcome<H3Result>> {
    const hasExplicitScript = typeof input.script === 'string';
    const hasInputText = typeof input.input === 'string';
    const hasScript = hasExplicitScript || hasInputText;
    if (input.stage != null && !H3_STAGES.includes(input.stage as Stage)) {
      return failedPackOutcome('h3_stage_invalid', `Unsupported H3 stage: ${input.stage}`);
    }
    const hasBlueprintId = typeof input.blueprintId === 'string' && input.blueprintId.trim() !== '';
    const hasDialectIntent = input.scenarioId != null || input.shots !== undefined || input.stage != null;
    // An explicit script (including its references) selects the handwritten directing lifecycle.
    // Generic `input` may be a preflight subject; explicit H3 scenario/shots/stage intent takes precedence.
    if (hasExplicitScript && !hasBlueprintId) {
      // continue into the directing lifecycle below
    } else if (hasDialectIntent) {
      return runDialectInput(input, deps);
    }
    if (hasBlueprintId) return failedPackOutcome('h3_blueprint_unsupported', 'H3 blueprintId authoring is not supported by the directing pack; provide a script or scenario/shots input');
    if (!hasScript) return failedPackOutcome('h3_input_missing', 'H3 prompt authoring requires script/input text or scenario/shots input');

    // Script requests use H3's hand-written directing lifecycle and preserve its retry/control-flow semantics.
    // 每一跳的正文落成盘上产物（front matter 与校验和由宿主算），board.md 逐跳记录——与 anima/krea2 同一份 artifact 契约。
    const hopLog = deps.runDir
      ? await createHopLog({ runDir: deps.runDir, run: basename(deps.runDir), pack: 'h3' })
      : undefined;
    const hopOf: Record<string, number> = {
      'script-analyst': 1,
      'beat-director': 2,
      writer: 3,
      'continuity-auditor': 4,
      repairer: 5,
    };
    const rounds = new Map<string, number>();
    const runnerFor = (roleId: string): ((taskText: string) => Promise<string>) | undefined => {
      if (!deps.runAgent || !(deps.hasAgent?.(roleId) ?? true)) return undefined;
      const hop = hopOf[roleId];
      return async (taskText) => {
        const startedAt = Date.now();
        const round = (rounds.get(roleId) ?? 0) + 1;
        rounds.set(roleId, round);
        try {
          const text = await deps.runAgent!(roleId, taskText);
          if (hopLog && hop !== undefined) {
            await hopLog.record({ hop, role: roleId, round, output: text, ms: Date.now() - startedAt });
          }
          return text;
        } catch (error) {
          if (hopLog && hop !== undefined) {
            await hopLog.fail({
              hop,
              role: roleId,
              round,
              ms: Date.now() - startedAt,
              reason: error instanceof Error ? error.message.slice(0, 160) : String(error),
            });
          }
          throw error;
        }
      };
    };
    const scriptAnalystRunner = runnerFor('script-analyst');
    const beatDirectorRunner = runnerFor('beat-director');
    const shotWriterRunner = runnerFor('writer');
    const judgeMode = input.judgeMode ?? 'fast';
    const auditorRunner = judgeMode === 'off' ? undefined : runnerFor('continuity-auditor');
    const repairerRunner = runnerFor('repairer');
    const oDeps: DirectingDeps = {
      ...(scriptAnalystRunner ? { scriptAnalystRunner } : {}),
      ...(beatDirectorRunner ? { beatDirectorRunner } : {}),
      ...(shotWriterRunner ? { shotWriterRunner } : {}),
      ...(auditorRunner ? { auditorRunner } : {}),
      ...(repairerRunner ? { repairerRunner } : {}),
    };
    const options = input.options ?? {};
    const references = input.references
      ?? (Array.isArray(options.references) ? options.references : undefined)
      ?? (Array.isArray(input.formFields?.references) ? input.formFields.references : undefined);
    const requestedStage = (input.stage as Stage | undefined) ?? (references?.length ? undefined : 't2va');
    const script = await resolveH3ScriptSource(input.script ?? input.input ?? '');
    if (script.error) return failedPackOutcome('h3_script_read_failed', script.error);
    const oInput: DirectingInput = {
      ...(script.text !== undefined ? { script: script.text } : {}),
      ...(input.project !== undefined ? { project: input.project } : {}),
      awaitUserApproval: input.awaitUserApproval === true,
      ...(input.rating !== undefined ? { rating: input.rating } : {}),
      stage: requestedStage,
      judgeMode,
      ...(references !== undefined ? { references } : {}),
      ...(input.resumeStoryboard !== undefined ? { resumeStoryboard: input.resumeStoryboard as DirectingIr } : {}),
    };
    const outcome = await orchestrateDirecting(oInput, oDeps);
    const artifactAdvisories: string[] = [];
    let artifactReceipt: { directory: string; paths: readonly string[] } | undefined;
    if (outcome.status === 'awaiting_approval' || outcome.status === 'completed') {
      const writer = deps.author?.writeArtifacts;
      if (writer) {
        try {
          artifactReceipt = await writer({
            ...(input.project?.trim() ? { directory: input.project.trim() } : {}),
            files: engineeringFiles(outcome.storyboard),
          });
          if (!artifactReceipt) artifactAdvisories.push('engineering_emit_unavailable: artifact writer returned no receipt');
        } catch (error) {
          artifactAdvisories.push(`engineering_emit_failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else {
        artifactAdvisories.push('engineering_emit_unavailable: host author.writeArtifacts service is not available');
      }
    }
    const advisories = [...outcome.advisories, ...artifactAdvisories];
    const stage: StageResult = {
      ok: outcome.ok,
      result: {
        text: outcome.storyboard.beats.flatMap((b) => b.shots.map((s) => s.prompt?.text ?? '')).filter(Boolean).join(String.fromCharCode(10, 10)),
        storyboard: outcome.storyboard,
      },
      gates: outcome.gates.map((g) => ({ ...g, target: 'h3' as const })) as StageResult['gates'],
      advisories,
      assumptions: [],
      targetSlotHint: 't2v.prompt',
      judgeFeedback: [],
      trace: { stages: outcome.trace as StageResult['trace'] extends { stages: infer T } ? T : never },
    };
    return {
      ok: outcome.ok,
      result: outcome.storyboard,
      authorRecord: {
        stage,
        topLevel: {
          quality: outcome.quality,
          status: outcome.status,
          ...(outcome.auditor !== undefined ? { auditor: outcome.auditor } : {}),
          corrections: outcome.corrections,
          loopExhausted: outcome.loopExhausted,
          ...(artifactReceipt ? { engineeringArtifacts: artifactReceipt } : {}),
        },
        repairRounds: outcome.corrections,
        enrich: 0,
      },
      status: outcome.status,
      checkpoint: outcome.loopExhausted ? { loopExhausted: true, corrections: outcome.corrections } : undefined,
      gates: outcome.gates.map((g) => ({ rule: g.rule, severity: h3Severity(g.severity), detail: g.detail, source: g.source, target: 'h3' as const })),
      advisories,
      trace: outcome.trace as readonly { name: string; ms: number }[],
    };
  },
};

export default h3Pack;
