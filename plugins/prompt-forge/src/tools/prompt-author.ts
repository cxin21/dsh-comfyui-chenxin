import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import z from '@deepseek-ai/schemastery';
import type { Config } from '../plugin/config.js';
import { getPack, listReadyPacks } from '../plugin/registry.js';
import { resolvePackRoleGrants } from '../kernel/pack/grants-decl.js';
import { getPackSkillContents } from '../kernel/pack/skill-registry.js';
import type {
  ModelPack,
  PackAuthorServices,
  PackInput,
  PackIntentDraft,
  PackIntentRequest,
  PackOutcome,
} from '../kernel/pack/types.js';
import { createCancelGuard, CallerCancelledError } from '../kernel/llm/cancel.js';
import { createDirectIntentProvider } from '../kernel/llm/direct-provider.js';
import { resolveRoute, type ExecLike } from '../llm/route.js';
import { createEvidenceDeps, createProductionCriticProvider } from '../kernel/eval/judge-assembly.js';
import { assembleEnvelope, computeNextAction, targetSlotHint, type EnvelopeObservability } from '../kernel/envelope/index.js';
import { runStage } from '../kernel/stage/run-stage.js';
import type { PipelineInput, StageResult } from '../kernel/stage/types.js';
import type { DialectContract } from '../kernel/dialect/contract.js';
import { resolveRating } from '../kernel/safety/rating.js';
import { checkBoundaries } from '../kernel/safety/boundaries.js';
import type { Rating, Target } from '../kernel/types.js';
import { resolveCaptainPlan } from '../kernel/captain/resolve.js';
import { analyzeBlueprintIncremental } from '../kernel/store/blueprint-analyzer.js';
import { createBlueprintRepo, type RepoSettingsScope } from '../kernel/store/blueprint-repo.js';
import { enrichBlueprint, type EnrichOptions } from '../kernel/enrichment/engine.js';
import { settingsNamespace } from '../kernel/compat/settings-namespace.js';
import { migrateLegacySettingsSection, registerOrReuseNamespace } from '../kernel/profiles/storage-v2.js';
import { defaultFeedbackDbPath } from './prompt-feedback.js';
import { recordGeneration } from '../kernel/store/feedback-store.js';
import { getPresetRoot } from '../kernel/resources/resolve.js';
import { getStylePreset } from '../kernel/styles/registry.js';
import { recommendArtDirection } from '../kernel/aesthetics/recommend.js';
import {
  beginWorkflowScope,
  endWorkflowScope,
  isNestedWorkflowCall,
} from '../kernel/workflow/guard.js';
import { WorkflowEngine } from '../kernel/workflow/engine.js';
import type { RoleToolGuard } from '../kernel/grants/enforce.js';

const BLUEPRINT_SETTINGS_NS = 'prompt-forge-blueprints';
const BLUEPRINT_LEGACY_SETTINGS_NS = 'prompt-master-blueprints';
const blueprintScopeCache = new WeakMap<object, RepoSettingsScope | undefined>();
const MAX_FEEDBACK_TEXT = 32_000;
const PROJECT_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export type AuthorIntentRequest = PackIntentRequest;
export type AuthorDraft = PackIntentDraft;
export type AuthorIntentFn = PackAuthorServices['runIntent'];

export interface AuthorArgs {
  target?: string;
  input?: string;
  script?: string;
  project?: string;
  await_user_approval?: boolean;
  resume_storyboard?: unknown;
  variant?: string;
  stage?: string;
  scenario_id?: string;
  form_fields?: Record<string, unknown>;
  shots?: unknown;
  references?: unknown[];
  blueprint?: unknown;
  options?: Record<string, unknown>;
  rating?: Rating;
  style_id?: string;
  conformity?: number;
  clarify?: 'ask' | 'auto';
  blueprint_id?: string;
  judge_mode?: 'off' | 'fast' | 'strict';
  captain?: 'auto' | 'on' | 'off';
  judgeRepair?: boolean;
  enrich?: boolean;
  outputLang?: 'en' | 'zh' | 'ja';
  art_direction?: Record<string, unknown>;
}

/** Ready state is derived from the pack registry, never from a target-name table. */
export function isDialectReady(target: string): boolean {
  const pack = getPack(target);
  return pack?.status === 'ready' && pack.dialect?.id === pack.id;
}

export function makeGenerationId(): string {
  return `gen_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Common envelope projection of judge data; rule-critical skips are not judged results. */
export function judgeTopLevel(stage: StageResult): Record<string, unknown> {
  const judge = stage.judge;
  if (judge !== undefined && 'skipped' in judge && judge.skipped === true && judge.reason === 'rule_critical') return {};
  return {
    ...(judge !== undefined ? { judge } : {}),
    ...(stage.debate !== undefined ? { debate: stage.debate } : {}),
    ...(stage.judgeFeedback !== undefined ? { judgeFeedback: stage.judgeFeedback } : {}),
  };
}

/** Test/deployment seam shared with prompt-feedback; this does not alter pack dispatch. */
let feedbackDbPathOverride: string | null = null;
export function setAuthorFeedbackDbPath(path: string | null): void {
  feedbackDbPathOverride = path;
}

function feedbackDbPath(): string | undefined {
  try {
    return feedbackDbPathOverride ?? defaultFeedbackDbPath();
  } catch {
    return undefined;
  }
}

function finalOutputText(stage: StageResult): string {
  try {
    return JSON.stringify(stage.result)?.slice(0, MAX_FEEDBACK_TEXT) ?? '';
  } catch {
    return '';
  }
}

function recordGenerationSafe(args: {
  id: string;
  target: Target;
  variant?: string;
  judgeMode: 'off' | 'fast' | 'strict';
  input: string;
  stage: StageResult;
  repairRounds: number;
  advisories: string[];
  enrich: 0 | 1;
  rating: Rating;
}): void {
  try {
    const path = feedbackDbPath();
    if (!path) return;
    const judge = args.stage.judge;
    const hasVerdict = judge !== undefined && 'verdict' in judge;
    recordGeneration(path, {
      id: args.id,
      created_at: Date.now(),
      target: args.target,
      ...(args.variant !== undefined ? { variant: args.variant } : {}),
      judge_mode: args.judgeMode,
      input_digest: createHash('sha256').update(args.input, 'utf8').digest('hex'),
      final_output: finalOutputText(args.stage),
      ...(hasVerdict ? { judge_score: judge.score, judge_verdict: judge.verdict } : {}),
      ...(args.stage.debate !== undefined ? { debate_json: JSON.stringify(args.stage.debate) } : {}),
      repair_rounds: args.repairRounds,
      enrich: args.enrich,
      rating: args.rating,
    });
  } catch {
    args.advisories.push('feedback_write_failed');
  }
}

function blueprintSettingsScope(ctx: Context): RepoSettingsScope | undefined {
  const service = (ctx as unknown as { settings?: unknown }).settings;
  if (!service || typeof service !== 'object') return undefined;
  if (blueprintScopeCache.has(service)) return blueprintScopeCache.get(service);
  let scope: RepoSettingsScope | undefined;
  try {
    const owner = registerOrReuseNamespace<{ blueprints: Record<string, string> }>(
      ctx,
      settingsNamespace(BLUEPRINT_SETTINGS_NS),
      z.object({ blueprints: z.dict(z.string(), z.string()).default({}) }),
    );
    migrateLegacySettingsSection(ctx, settingsNamespace(BLUEPRINT_SETTINGS_NS), BLUEPRINT_LEGACY_SETTINGS_NS, 'blueprints');
    const read = (): Record<string, string> =>
      (owner.get() as unknown as { blueprints?: Record<string, string> } | undefined)?.blueprints ?? {};
    scope = {
      get: () => read(),
      update: async (patch) => owner.update({ blueprints: { ...read(), ...patch } }),
      replace: async (section) => owner.replace({ blueprints: section }),
    };
  } catch {
    scope = undefined;
  }
  blueprintScopeCache.set(service, scope);
  return scope;
}

function projectSlug(value: unknown): string {
  const normalized = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '');
  return (normalized || 'untitled').slice(0, 80);
}

function isWithin(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

/** Host-owned artifact writer: path traversal and symlink escapes are rejected. */
function createArtifactWriter(defaultProject: string): NonNullable<PackAuthorServices['writeArtifacts']> {
  return async (request) => {
    const presetRoot = getPresetRoot();
    if (!presetRoot || !isAbsolute(presetRoot)) return undefined;
    const hint = request.directory ?? defaultProject;
    if (!PROJECT_SEGMENT.test(hint) || hint === '.' || hint === '..') throw new Error('unsafe_artifact_directory');
    const realPresetRoot = await realpath(presetRoot);
    const outputRoot = resolve(realPresetRoot, 'temp', 'prompt-forge');
    await mkdir(outputRoot, { recursive: true });
    const realRoot = await realpath(outputRoot);
    if (!isWithin(realPresetRoot, realRoot)) throw new Error('artifact_root_symlink_escape');
    const projectDir = resolve(realRoot, hint);
    if (!isWithin(realRoot, projectDir)) throw new Error('unsafe_artifact_directory');
    await mkdir(projectDir, { recursive: true });
    const realProject = await realpath(projectDir);
    if (!isWithin(realRoot, realProject)) throw new Error('artifact_directory_symlink_escape');
    const paths: string[] = [];
    for (const [name, content] of Object.entries(request.files)) {
      if (!name || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
        throw new Error(`unsafe_artifact_path:${name}`);
      }
      const parts = name.split('/');
      if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error(`unsafe_artifact_path:${name}`);
      const destination = resolve(realProject, ...parts);
      if (!isWithin(realProject, destination) || destination === realProject) throw new Error(`unsafe_artifact_path:${name}`);
      await mkdir(dirname(destination), { recursive: true });
      const parent = await realpath(dirname(destination));
      if (!isWithin(realProject, parent)) throw new Error(`artifact_parent_symlink_escape:${name}`);
      try {
        if ((await lstat(destination)).isSymbolicLink()) throw new Error(`artifact_symlink_rejected:${name}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await writeFile(destination, content);
      paths.push(relative(realRoot, destination).split(sep).join('/'));
    }
    return { directory: relative(realRoot, realProject).split(sep).join('/'), paths };
  };
}

function workflowSnapshot(workflow: WorkflowEngine): NonNullable<EnvelopeObservability['workflow']> {
  const trace = workflow.snapshot();
  return { nodes: trace.nodes, totalMs: trace.totalMs };
}

function recordFrom(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

function failedStage(target: string, rule: string, detail: string): StageResult {
  const dialect = getPack(target)?.dialect;
  return {
    ok: false,
    result: {},
    gates: [{ rule, target: target as Target, severity: 'critical', detail, source: 'tools/prompt-author' }],
    advisories: [],
    assumptions: [],
    targetSlotHint: dialect?.targetSlotHint ?? targetSlotHint(target),
  };
}

function textForPreflight(args: AuthorArgs): string {
  const chunks: string[] = [];
  if (typeof args.input === 'string') chunks.push(args.input);
  if (typeof args.script === 'string') chunks.push(args.script);
  for (const value of [args.form_fields, args.shots, args.references, args.blueprint]) {
    if (value === undefined) continue;
    try {
      chunks.push(JSON.stringify(value));
    } catch {
      /* non-serializable host input is omitted from keyword preflight */
    }
  }
  return chunks.join('\n');
}

function hasRequestPayload(args: AuthorArgs): boolean {
  return Boolean(
    args.input?.trim() || args.script?.trim() || args.scenario_id?.trim() || args.blueprint_id?.trim() ||
    args.shots !== undefined || args.references?.length || args.form_fields && Object.keys(args.form_fields).length ||
    args.blueprint !== undefined,
  );
}

function buildPackInput(args: AuthorArgs, generationId: string, rating: Rating): PackInput {
  return {
    generationId,
    input: args.input ?? '',
    script: args.script,
    project: projectSlug(args.project),
    rating,
    ratingExplicit: args.rating !== undefined,
    variant: args.variant,
    stage: args.stage,
    scenarioId: args.scenario_id?.trim() || undefined,
    shots: args.shots,
    references: args.references,
    formFields: args.form_fields,
    styleId: args.style_id,
    conformity: args.conformity,
    blueprintId: args.blueprint_id?.trim() || undefined,
    judgeMode: args.judge_mode ?? 'fast',
    judgeModeExplicit: args.judge_mode,
    clarify: args.clarify ?? 'auto',
    enrich: args.enrich,
    captain: args.captain ?? 'auto',
    judgeRepair: args.judgeRepair ?? true,
    outputLang: args.outputLang,
    artDirection: args.art_direction,
    awaitUserApproval: args.await_user_approval ?? false,
    resumeStoryboard: args.resume_storyboard,
    blueprint: args.blueprint,
    options: args.options,
  };
}

function invokeStage(input: PipelineInput, dialect?: DialectContract): StageResult | Promise<StageResult> {
  if (input.judge === undefined || input.judge === 'off') {
    return runStage(input as Omit<PipelineInput, 'judge'> & { judge?: 'off' }, dialect);
  }
  return runStage(input as Omit<PipelineInput, 'judge'> & { judge?: 'fast' | 'strict' }, dialect);
}

function buildAuthorServices(
  ctx: Context,
  exec: ToolRunContext,
  pack: ModelPack,
  workflow: WorkflowEngine,
  runPackAgent: (roleId: string, taskText: string) => Promise<string>,
  hasAgent: (roleId: string) => boolean,
  packInput: PackInput,
): PackAuthorServices {
  const live = exec as unknown as ExecLike;
  const route = () => resolveRoute(live);
  const runAsLlm = (roleId: string) => async (request: { system: string; user: string }) =>
    runPackAgent(roleId, `${request.system}\n\n${request.user}`);
  const scope = blueprintSettingsScope(ctx);
  const blueprintRepo = scope ? createBlueprintRepo({ settings: scope }) : undefined;
  const directIntent = createDirectIntentProvider(ctx, { runRole: runPackAgent });
  return {
    runIntent: (request) => directIntent(request, live),
    runStage: invokeStage,
    criticProvider: createProductionCriticProvider(ctx, {
      parent: live.agent,
      signal: live.signal,
      resolveRoute: route,
    }),
    evidenceDeps: createEvidenceDeps(pack.evidenceSpec?.() ?? { tools: [] }),
    judgeMode: packInput.judgeMode,
    originalIntent: packInput.input,
    declaredRating: packInput.rating,
    resolveRating,
    checkBoundaries,
    loadBlueprint: (id) => blueprintRepo?.load(id),
    saveBlueprint: (id, blueprint) => {
      if (!blueprintRepo) throw new Error('blueprint_store_unavailable');
      return blueprintRepo.save(id, blueprint);
    },
    analyzeBlueprintIncremental: (oldBlueprint, input, signal) =>
      analyzeBlueprintIncremental(ctx, route(), oldBlueprint, input, {
        llm: runAsLlm('author'),
        signal: signal ?? live.signal,
      }),
    enrichBlueprint: (blueprint, options: EnrichOptions) =>
      enrichBlueprint(ctx, route(), blueprint, {
        ...options,
        llm: options.llm ?? runAsLlm('enrich'),
        signal: options.signal ?? live.signal,
      }),
    runCaptain: (captainContext, roleId = 'captain') => {
      const runner = pack.agents.roles[roleId] && hasAgent(roleId)
        ? (taskText: string) => runPackAgent(roleId, taskText)
        : undefined;
      return resolveCaptainPlan(runner, captainContext);
    },
    writeArtifacts: createArtifactWriter(projectSlug(packInput.project)),
    resolveRoute: route,
  };
}

export function registerAuthorTool(
  ctx: Context,
  _config: Config,
  roleToolGuard?: RoleToolGuard | (() => RoleToolGuard | undefined),
) {
  const readyPacks = listReadyPacks();
  const description =
    '统一提示词工程主入口：从已注册的 ready Model Pack 选择目标，每次只调用目标 pack.run 一次；PackAuthorRecord 统一装配 P1 Envelope、反馈记录与下一步建议。' +
    `当前 ready packs：${readyPacks.map((id) => `${id}=ready`).join(' ') || '(无)'}.` +
    'H3 可提供 script 或 scenario_id/form_fields/shots/references；Anima、H3 与其他 pack 的字段由各自 pack/dialect 校验。' +
    '失败时读取 next_action；H3 引用资产只使用实际传入的素材，不虚构缺失引用。';

  return defineTool({
    name: 'prompt_author',
    description,
    parameters: {
      target: { type: 'string', default: 'anima', description: `目标 pack id；可选 ready: ${readyPacks.join(' | ')}` },
      input: { type: 'string', description: '创作意图或自然语言提示；场景型 pack 可通过 script/scenario/shots 提供结构化输入' },
      script: { type: 'string', description: '短剧/文本内容或 pack 定义的文件引用' },
      project: { type: 'string', description: '工程名；仅 pack 需要工程落盘时使用' },
      await_user_approval: { type: 'boolean', default: false, description: '是否在 pack 定义的审批检查点挂起并返回可续跑 checkpoint' },
      resume_storyboard: { type: 'object', additionalProperties: true, description: '传回 pack 返回的 checkpoint，按 pack 定义恢复' },
      variant: { type: 'string', description: 'Pack-specific variant，由选中的 pack/dialect 校验' },
      stage: { type: 'string', description: 'Pack-specific stage，由选中的 pack/dialect 校验' },
      scenario_id: { type: 'string', description: '场景模板 id（适用的 pack）' },
      form_fields: { type: 'object', additionalProperties: true, description: '场景表单输入' },
      shots: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Pack-specific shot structure' },
      references: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '实际提供的图片/视频/音频引用' },
      blueprint: { type: 'object', additionalProperties: true, description: 'Pack-specific in-memory blueprint' },
      options: { type: 'object', additionalProperties: true, description: 'Pack-specific options; kernel passes through without interpreting' },
      rating: { type: 'string', enum: ['safe', 'sensitive', 'explicit'], description: 'Optional content rating; omitted values may be resolved deterministically from input' },
      style_id: { type: 'string', description: 'Optional style preset id' },
      conformity: { type: 'number', default: 0.6, description: 'Style conformity' },
      clarify: { type: 'string', enum: ['ask', 'auto'], default: 'auto', description: 'Clarification policy where supported' },
      blueprint_id: { type: 'string', description: 'Existing blueprint id for pack-supported incremental editing' },
      judge_mode: { type: 'string', enum: ['off', 'fast', 'strict'], default: 'fast', description: 'Review mode' },
      captain: { type: 'string', enum: ['auto', 'on', 'off'], default: 'auto', description: 'Captain quality planning policy where supported' },
      judgeRepair: { type: 'boolean', default: true, description: 'Whether repair rounds are reviewed' },
      enrich: { type: 'boolean', default: true, description: 'Whether pack-supported enrichment is enabled' },
      outputLang: { type: 'string', enum: ['en', 'zh', 'ja'], description: 'Preferred output language where supported' },
      art_direction: { type: 'object', additionalProperties: true, description: 'Pack-specific art direction selections' },
    },
    output: {
      schema: { type: 'string', description: 'P1 Envelope JSON string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(rawArgs: AuthorArgs, exec: ToolRunContext): Promise<string> {
      const args = rawArgs ?? {};
      const target = String(args.target ?? 'anima').trim();
      const pack = getPack(target);
      if (!pack || pack.status !== 'ready' || pack.dialect?.id !== pack.id) {
        const stage = failedStage(target, 'dialect_not_available', `No ready Model Pack registered for target '${target}'.`);
        return assembleEnvelope(stage, [], undefined, { generation_id: makeGenerationId() }, { next_action: 'manual' });
      }
      if (!hasRequestPayload(args)) {
        const stage = failedStage(target, 'author_input_required', 'Provide input, script, scenario, shots, references, blueprint, or form_fields.');
        return assembleEnvelope(stage, [], undefined, { generation_id: makeGenerationId() }, { next_action: 'retry_input' });
      }

      const inputForPreflight = textForPreflight(args);
      const resolved = resolveRating(args.rating, inputForPreflight);
      const advisories: string[] = [];
      if (resolved.escalatedFrom) advisories.push(`rating_escalated:${resolved.rating}`);
      const violations = checkBoundaries(inputForPreflight, resolved.rating);
      if (violations.length > 0) {
        const stage = failedStage(
          target,
          'safety_boundary',
          violations.map((violation) => `${violation.gate}:${violation.matched}`).join('; '),
        );
        return assembleEnvelope(stage, advisories, undefined, { generation_id: makeGenerationId(), rating: resolved.rating }, { next_action: 'manual' });
      }

      const generationId = makeGenerationId();
      const cancel = createCancelGuard(exec.signal, 'prompt_author');
      if (isNestedWorkflowCall(ctx)) {
        cancel.dispose();
        const stage = failedStage(target, 'nested_workflow_call', 'A prompt_author call from a pack-owned role was blocked to prevent recursive workflow execution.');
        return assembleEnvelope(stage, advisories, undefined, { generation_id: generationId }, { next_action: 'manual' });
      }
      const activeRoleToolGuard = typeof roleToolGuard === 'function' ? roleToolGuard() : roleToolGuard;
      if (!activeRoleToolGuard) {
        cancel.dispose();
        const stage = failedStage(target, 'role_tool_guard_unavailable', 'RoleToolGuard is required before executing a ready pack.');
        return assembleEnvelope(stage, advisories, undefined, { generation_id: generationId }, { next_action: 'manual' });
      }

      beginWorkflowScope(ctx);
      try {
        cancel.throwIfCancelled();
        const grantsFor = (roleId: string) => resolvePackRoleGrants(pack, roleId);
        const skillContentFor = (packId: string, refs: readonly string[]) => getPackSkillContents(packId as Target, refs);
        for (const roleId of Object.keys(pack.agents.roles)) {
          const grants = grantsFor(roleId);
          if (!grants) throw new Error(`role_grants_unresolved:${pack.id}:${roleId}`);
          const available = skillContentFor(pack.id, grants.skills.map((item) => item.ref));
          const missing = grants.skills.map((item) => item.ref).filter((ref) => !available.has(ref));
          if (missing.length > 0) throw new Error(`role_skill_content_unresolved:${pack.id}:${roleId}:${missing.join(',')}`);
        }
        const live = exec as unknown as ExecLike;
        const workflow = new WorkflowEngine({
          ctx,
          resolveRoute: () => resolveRoute(live),
          parent: live.agent,
          signal: exec.signal,
          grantsFor,
          roleToolGuard: activeRoleToolGuard,
          skillContentFor,
        });
        const hasAgent = (roleId: string) =>
          Boolean(pack.agents.roles[roleId]) && workflow.hasExecutor({ id: roleId, role: roleId });
        const runPackAgent = async (roleId: string, taskText: string): Promise<string> => {
          const role = pack.agents.roles[roleId];
          if (!role) throw new Error(`pack_role_not_declared:${pack.id}:${roleId}`);
          cancel.throwIfCancelled();
          const text = await workflow.runRole({ id: roleId, role: roleId, labelPrefix: role.name }, taskText);
          cancel.throwIfCancelled();
          return text;
        };
        const packInput = buildPackInput(args, generationId, resolved.rating);
        const author = buildAuthorServices(ctx, exec, pack, workflow, runPackAgent, hasAgent, packInput);
        const outcome: PackOutcome = await cancel.race(pack.run(packInput, {
          runAgent: runPackAgent,
          hasAgent,
          signal: exec.signal,
          author,
        }));
        cancel.throwIfCancelled();
        const authorRecord = outcome.authorRecord;
        if (outcome.ok && !authorRecord?.stage) throw new Error(`pack_author_record_missing:${pack.id}`);
        const stage: StageResult = authorRecord?.stage ?? {
          ok: false,
          result: recordFrom(outcome.result),
          gates: outcome.gates.map((gate) => ({ ...gate, target: pack.id })) as StageResult['gates'],
          advisories: [...(outcome.advisories ?? [])],
          assumptions: [],
          targetSlotHint: pack.dialect.targetSlotHint,
        };
        const finalAdvisories = [...advisories, ...(outcome.advisories ?? [])];
        const status = outcome.status ?? (outcome.ok ? 'completed' : 'failed');
        const workflowTrace = workflowSnapshot(workflow);
        const observability: EnvelopeObservability = {
          ...(authorRecord?.observability ?? {}),
          workflow: workflowTrace,
        };
        const topLevel: Record<string, unknown> = {
          ...(authorRecord?.topLevel ?? {}),
          ...judgeTopLevel(stage),
          generation_id: generationId,
          rating: resolved.rating,
          aesthetics: recommendArtDirection({
            media: pack.dialect.capabilities?.media_targets?.[0] === 'video' ? 'video' : 'image',
            hasMotionIntent: false,
            hasLighting: false,
            hasComposition: false,
            hasFocal: false,
            ...(args.style_id && getStylePreset(args.style_id)?.art_direction_hints
              ? { presetHints: getStylePreset(args.style_id)?.art_direction_hints }
              : {}),
          }),
          ...(args.style_id ? { style: { id: args.style_id } } : {}),
          ...(status ? { status } : {}),
        };
        if (status === 'completed') {
          recordGenerationSafe({
            id: generationId,
            target: pack.id,
            variant: args.variant,
            judgeMode: args.judge_mode ?? 'fast',
            input: inputForPreflight,
            stage,
            repairRounds: authorRecord?.repairRounds ?? 0,
            advisories: finalAdvisories,
            enrich: authorRecord?.enrich ?? 0,
            rating: resolved.rating,
          });
        }
        const nextAction = status === 'awaiting_approval'
          ? { next_action: 'manual' as const }
          : { next_action: computeNextAction(stage, { repairHints: authorRecord?.repairHints ? [...authorRecord.repairHints] : undefined, repaired: authorRecord?.repaired }),
              ...(authorRecord?.repairHints ? { repair_hints: [...authorRecord.repairHints] } : {}) };
        return assembleEnvelope(stage, finalAdvisories, observability, topLevel, nextAction);
      } catch (error) {
        if (error instanceof CallerCancelledError || exec.signal.aborted) throw error;
        const detail = error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240);
        const stage = failedStage(target, 'pack_execution_failed', detail);
        return assembleEnvelope(stage, advisories, undefined, { generation_id: generationId }, { next_action: 'manual' });
      } finally {
        endWorkflowScope(ctx);
        cancel.dispose();
      }
    },
  });
}
