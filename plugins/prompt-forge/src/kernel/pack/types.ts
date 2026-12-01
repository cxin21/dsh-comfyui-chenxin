/**
 * 模型包（pack）与角色（role）的内核契约（设计稿 §5）。
 *
 * 这一层是 **kernel 与 packs 之间的接缝**：
 * - kernel 定义「一个 pack 和一个角色长什么样」；
 * - packs 只填内容（persona / rules / blocks / grants / skills）；
 * - kernel 不得 import 任何 pack（硬约束），packs 之间也不得横向依赖。
 *
 * 为什么 AgentRole 的形状是「内容 + 授权 + 预算」三件套：
 * 一个角色如果只有 persona 和 rules，它就只是一段提示词；
 * 加上 grants（能用什么）和 budget（能用多少）之后，它才成为一个**可调度单元**。
 */
import type { GrantDeclaration, RoleId, SkillGrant, ToolGrant } from '../grants/types.js';
import type { PackTeamPlan } from '../team/plan.js';
import type { KnowledgeSpec, StylesSpec } from './knowledge-spec.js';

/** 目标模型标识。与 `DialectContract.id` 同名同值。 */
/**
 * 复用 kernel/types.ts 的开放别名（§11：加模型不改 kernel）。
 * 这里保留 re-export 以免破坏既有 import。
 */
export type { Target } from '../types.js';
import type { Severity, Target } from '../types.js';

/** 数据块：喂给角色的原始数据。tag 必须是 taskText 五槽位骨架认识的槽名。 */
export interface DataBlock {
  readonly tag: string;
  readonly body: string;
}

/** 输出契约引用。`json` 是裸 JSON schema（不含 markdown fence）。 */
export interface SchemaRef {
  readonly name: string;
  readonly json: Readonly<Record<string, unknown>>;
}

/**
 * 角色预算（token）。
 *
 * 这不是装饰性字段：角色提示词的长度直接决定模型能不能一次读懂全部约束。
 * 超出 `total` 时由 pack 决定截断顺序（通常保 rules 与 output_contract，截 data）。
 */
export interface RoleBudget {
  /** persona 正文的目标 token 数。 */
  readonly personaTokens: number;
  /** 数据块合计的目标 token 数（超了由 pack 裁剪数据，不动约束）。 */
  readonly dataTokens: number;
  /** 行为谓词的目标 token 数。 */
  readonly rulesTokens: number;
  /** 输出契约的目标 token 数。 */
  readonly outputTokens: number;
  /** 硬上限。超过则 pack 必须裁剪后再拼装。 */
  readonly total: number;
}

/** 角色运行期上下文：`blocks()` 用它拿到本次调用的数据。 */
export interface RoleContext {
  /** 原始用户输入。 */
  readonly input: string;
  /** 本次调用的附加数据（由 pack 决定放什么）。 */
  readonly data: Readonly<Record<string, unknown>>;
  /** 本次调用的选项（模型专属）。 */
  readonly options: Readonly<Record<string, unknown>>;
}

/**
 * 一个 LLM 角色。
 *
 * ★ `persona` 是**模型专属**的：同名角色在不同 pack 下的 persona 没有一句可以共享。
 * 共享的只有「角色的形状」——就是本接口。
 */
export interface AgentRole {
  readonly id: RoleId;
  /** subagent 名（kernel 的 teammateName 会加 `pm-` 前缀并做去重）。 */
  readonly name: string;
  /** ★ system prompt 正文，模型专属，不可跨 pack 共享。 */
  readonly persona: string;
  /** 该角色的输出契约（裸 JSON schema）。 */
  readonly outputSchema: SchemaRef;
  /** 喂给它的数据块（模型专属）。 */
  blocks(ctx: RoleContext): readonly DataBlock[];
  /** 行为谓词（模型专属）。 */
  readonly rules: readonly string[];
  /** 该角色额外授予的工具（相对 pack 级只能收窄，不能扩权）。 */
  readonly tools?: readonly ToolGrant[];
  /** 该角色额外授予的技能（相对 pack 级只能收窄，不能扩权）。 */
  readonly skills?: readonly SkillGrant[];
  /** token 预算与注意力排布（模型专属）。 */
  readonly budget?: RoleBudget;
}

/** 一个 pack 的全部角色。 */
export interface AgentTeam {
  readonly roles: Readonly<Record<RoleId, AgentRole>>;
}

/**
 * pack 级授权声明。
 *
 * pack 级是「这个模型的所有角色默认能用什么」；
 * 角色级只能收窄（deny / onlyRoles），不能扩权——见 grants/validate.ts。
 */
export interface PackGrants {
  readonly declaration: GrantDeclaration;
}

// ─────────────────────────────────────────────────────────────
// ModelPack 接缝（设计稿 §5.1）
//
// 这一组类型是 kernel 与 packs 之间的**装配契约**。P0 阶段先落形状，
// 不切换任何现有调用路径（prompt-author 仍直调 orchestrator）——
// 因此这里只描述「一个 pack 长什么样」，不承诺 pack.run 已被消费。
// ─────────────────────────────────────────────────────────────
import type { DialectContract } from '../dialect/contract.js';
import type { Rating } from '../types.js';
import type { EnvelopeObservability, RepairHint } from '../envelope/index.js';
import type { PipelineInput, StageResult } from '../stage/types.js';
import type { EvidenceSpec } from '../eval/evidence-spec.js';
import type { CriticProvider } from '../eval/critic.js';
import type { EvidenceDeps } from '../eval/evidence.js';
import type { BlueprintV1 } from '../store/blueprint-schema.js';
import type { EnrichOptions, EnrichResult } from '../enrichment/engine.js';
import type { CaptainContext } from '../captain/resolve.js';
import type { ResolvedCaptainPlan } from '../captain/plan.js';
import type { BoundaryViolation } from '../safety/boundaries.js';

/** Model-neutral request passed by a pack to the host's configured intent provider. */
export interface PackIntentRequest {
  readonly target: Target;
  readonly input: string;
  /** Preflight-resolved content rating is part of intent context, not a pack-specific option. */
  readonly rating?: Rating;
  readonly outputLang?: 'en' | 'zh' | 'ja';
  readonly styleId?: string;
  readonly conformity?: number;
  readonly judgeMode?: 'off' | 'fast' | 'strict';
  readonly round: number;
  readonly variant?: string;
  readonly scenarioId?: string;
  readonly formFields?: Readonly<Record<string, unknown>>;
  readonly feedback?: string;
  readonly persona?: string;
  readonly schema?: string;
  readonly catalogCandidates?: string[];
  readonly clarify?: 'ask' | 'auto';
  readonly blueprintMode?: boolean;
  readonly blueprintExpectedMedia?: string;
  readonly anchorBlueprint?: BlueprintV1;
  readonly compositingMode?: boolean;
  readonly artDirection?: Readonly<Record<string, string>>;
  readonly blueprintId?: string;
}

/** The neutral structural result accepted from any dialect's intent provider. */
export interface PackIntentDraft {
  /** Pack-owned legacy structure; kernel preserves it without interpreting its schema. */
  readonly slots?: unknown;
  /** Pack-owned shot structure; kernel preserves it without interpreting its schema. */
  readonly shots?: unknown;
  readonly blueprint?: BlueprintV1;
  readonly missing?: string[];
  /** Pack-owned semantic structure; validated and narrowed by the selected pack. */
  readonly semantic?: unknown;
  readonly clarify_questions?: readonly string[];
}

export interface PackArtifactWriteRequest {
  /** Safe project-relative directory hint; host validates and resolves it under the preset temp root. */
  readonly directory?: string;
  readonly files: Readonly<Record<string, string | Uint8Array>>;
}

export interface PackArtifactWriteResult {
  readonly directory: string;
  readonly paths: readonly string[];
}

/** Host capabilities used by a hand-written pack author lifecycle. No target dispatch lives here. */
export interface PackAuthorServices {
  readonly runIntent?: (request: PackIntentRequest) => Promise<PackIntentDraft>;
  /** `runStage` is synchronous with judge off and asynchronous when a critic is enabled. */
  readonly runStage?: (input: PipelineInput, dialect: DialectContract) => StageResult | Promise<StageResult>;
  readonly criticProvider?: CriticProvider;
  readonly evidenceDeps?: EvidenceDeps;
  readonly judgeRepair?: boolean;
  readonly judgeMode?: 'off' | 'fast' | 'strict';
  readonly originalIntent?: string;
  readonly declaredRating?: Rating;
  /** Generic safety services for pack-owned file/input preflight before any LLM call. */
  readonly resolveRating?: (declared: Rating | undefined, corpus: string) => {
    rating: Rating;
    escalatedFrom?: Rating;
    source: 'input' | 'keyword';
  };
  readonly checkBoundaries?: (corpus: string, rating: Rating) => readonly BoundaryViolation[];
  readonly loadBlueprint?: (id: string) => BlueprintV1 | undefined;
  readonly saveBlueprint?: (id: string, blueprint: BlueprintV1) => Promise<unknown>;
  readonly analyzeBlueprintIncremental?: (oldBlueprint: BlueprintV1, input: string, signal?: AbortSignal) => Promise<BlueprintV1>;
  readonly enrichBlueprint?: (blueprint: BlueprintV1, options: EnrichOptions) => Promise<EnrichResult>;
  readonly runCaptain?: (context: CaptainContext, roleId?: string) => Promise<ResolvedCaptainPlan>;
  readonly writeArtifacts?: (request: PackArtifactWriteRequest) => Promise<PackArtifactWriteResult | undefined>;
  readonly resolveRoute?: () => { provider: string; model: string };
}

/** 一次 pack 调用的统一输入。字段与工具层参数一一对应，缺失字段由各 pack 自行缺省。 */
export interface PackInput {
  /** Stable invocation ID assigned once by the common prompt_author shell. */
  readonly generationId?: string;
  readonly input?: string;
  readonly script?: string;
  readonly project?: string;
  readonly rating?: Rating;
  /** Whether rating was explicitly selected or remains keyword-derived. */
  readonly ratingExplicit?: boolean;
  /** Pack-owned variant token; validated by the selected pack/dialect. */
  readonly variant?: string;
  readonly stage?: string;
  readonly scenarioId?: string;
  readonly shots?: unknown;
  readonly references?: unknown[];
  readonly formFields?: Readonly<Record<string, unknown>>;
  readonly styleId?: string;
  readonly conformity?: number;
  readonly blueprintId?: string;
  readonly judgeMode?: 'off' | 'fast' | 'strict';
  readonly judgeModeExplicit?: 'off' | 'fast' | 'strict';
  readonly clarify?: 'ask' | 'auto';
  readonly enrich?: boolean;
  readonly captain?: 'auto' | 'on' | 'off';
  readonly judgeRepair?: boolean;
  readonly outputLang?: 'en' | 'zh' | 'ja';
  readonly artDirection?: Readonly<Record<string, unknown>>;
  readonly awaitUserApproval?: boolean;
  readonly resumeStoryboard?: unknown;
  /** Pack-owned in-memory blueprint input; validated and narrowed by the selected pack. */
  readonly blueprint?: unknown;
  /** pack 专属透传（不进 kernel，kernel 不解释）。 */
  readonly options?: Readonly<Record<string, unknown>>;
}

/**
 * Dependencies shared by every pack. Model-specific knowledge, tools and role wiring
 * stay inside the selected pack; the kernel exposes only role execution and host services.
 */
export interface PackDeps {
  /** Execute a role declared by the selected pack through the guarded workflow engine. */
  readonly runAgent?: (roleId: string, taskText: string) => Promise<string>;
  /** Whether a declared role has a live executor under the current host transport. */
  readonly hasAgent?: (roleId: string) => boolean;
  readonly signal?: AbortSignal;
  readonly trace?: (name: string, ms: number) => void;
  /**
   * 本次出稿的团队运行目录（设计稿 §3.1）。
   *
   * 一次 `prompt_author` 一个目录：产物 md、board.md、events.jsonl 全落在里面。
   * 由宿主算好传入（`temp/prompt-forge/runs/<runId>/`）；缺省时走团队链的 pack
   * 必须**直接失败**而不是自己造一个临时目录——不然产物会散落在没法回收的地方。
   */
  readonly runDir?: string;
  /** Generic host capabilities used by a pack's handwritten author lifecycle. */
  readonly author?: PackAuthorServices;
}

/** 门（gate）的统一形状——两个 orchestrator 的 gate 都收敛到这里。 */
export interface PackGate {
  readonly rule: string;
  readonly severity: Severity;
  readonly detail: string;
  readonly source: string;
  readonly target?: Target;
}

/** Shared author projection consumed by the common prompt_author envelope shell. */
export interface PackAuthorRecord {
  readonly stage: StageResult;
  readonly observability?: EnvelopeObservability;
  readonly topLevel?: Readonly<Record<string, unknown>>;
  readonly repairHints?: readonly RepairHint[];
  readonly repaired?: boolean;
  readonly repairRounds: number;
  readonly enrich: 0 | 1;
}

/** Model-neutral result from any pack-owned handwritten run function. */
export interface PackOutcome<TResult = unknown> {
  readonly ok: boolean;
  readonly result: TResult;
  /** Required for prompt_author; other pack consumers may omit it. */
  readonly authorRecord?: PackAuthorRecord;
  readonly status?: 'awaiting_approval' | 'completed' | 'failed';
  readonly checkpoint?: unknown;
  readonly gates: readonly PackGate[];
  readonly advisories: readonly string[];
  readonly trace?: readonly { name: string; ms: number }[];
}

/**
 * 一个模型包。这是「每个模型一个 agent 团队 + 自己的 LLM 编排」的落点。
 *
 * ★ 硬约束：kernel 不得 import 任何具体 pack；packs 之间不得横向依赖。
 * ★ `run` 的控制流由各 pack 自己写——**不是**通用管线解释器（见设计稿 §12）。
 */
export interface ModelPack<TResult = unknown> {
  readonly id: Target;
  readonly label: string;
  /** Optional profile associations used by generic profile_list filtering. */
  readonly profileTargets?: Readonly<Record<string, readonly string[]>>;
  readonly status: 'ready' | 'pending';
  /** 方言契约。P0 由 pack 从 dialect 注册表解析后注入。 */
  readonly dialect: DialectContract;
  readonly agents: AgentTeam;
  /**
   * 可选：该 pack 的团队跳表（设计稿 §2.2）。
   *
   * 拓扑按 pack 定——anima 五跳、h3 六跳、krea2 一跳。声明了 `team` 的 pack
   * 走 `kernel/team` 的协调器；没有声明的 pack 保留自己手写的控制流。
   */
  readonly team?: PackTeamPlan;
  run(input: PackInput, deps: PackDeps): Promise<PackOutcome<TResult>>;
  /**
   * 可选：评审证据规格（§5.3 / §7：证据适配器归 pack）。
   *
   * kernel 的 `createEvidenceDeps(spec)` 只做装配与降级，不认识任何模型名；
   * 「该装配哪些证据源 + 适配器怎么实现」由 pack 在此声明（权威来源是 rubric
   * 的 `evidenceTools`，这里的 adapters 是它的实现）。
   */
  evidenceSpec?(): EvidenceSpec;
  /**
   * 可选：部署禁令词表（§7：kernel 只认「名字列表」）。
   *
   * 例：anima 的 LIGHTING_BAN——camera-anima 部署约束下光照由 LoRA 承接，扩写/修复侧
   * 不得产出这些词。kernel 的 `enrichBlueprint(opts.deploymentBans)` 只负责拼该段文案，
   * 不认识任何模型名；「禁哪些词」由 pack 声明。
   */
  readonly deploymentBans?: readonly string[];
  /** 可选：知识层访问器（§5.3 / §8.2）——工具层经它取词表/分词/关系面，不再直接 import pack 内部。 */
  readonly knowledge?: KnowledgeSpec;
  /** 可选：风格预设目录（相对 `assets/packs/<id>/`，§5.1）。 */
  readonly styles?: StylesSpec;
  /** 加载期自检：资源缺失时抛错，fail-fast。 */
  assertReady?(): void;
}
