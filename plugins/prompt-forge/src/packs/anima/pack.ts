/**
 * Anima 模型包（P0 接缝骨架）。
 *
 * ★ 本 pack 承载 anima 独有的：5 角色 persona / 授权 / 编排控制流。
 * ★ P0：run 无损转发到现有 orchestrateCompositing，prompt-author 仍直调编排器
 *   （链路未切换，行为完全不变）；本文件由 registry + 单测验证形状与等价。
 * ★ 角色 persona 从既有常量 re-export，不复制正文——P1 才把正文搬进 pack 目录。
 */
import type {
  ModelPack, PackInput, PackDeps, PackOutcome, PackIntentDraft, PackIntentRequest, AgentTeam, DataBlock, RoleContext, PackGate,
} from '../../kernel/pack/types.js';
import type { StageResult } from '../../kernel/stage/types.js';
import { CallerCancelledError, createCancelGuard } from '../../kernel/llm/cancel.js';
import type { Rating, AuditGate } from '../../kernel/types.js';
import { resolveCaptainPlan, shouldRunCaptain, type CaptainContext } from '../../kernel/captain/resolve.js';
import { fallbackPlan, planDeferredAdvisories, type ResolvedCaptainPlan } from '../../kernel/captain/plan.js';
import type { SemanticBlueprint, SemanticSubject } from '../../kernel/store/blueprint-semantic-schema.js';
import { validateSemanticBlueprint } from '../../kernel/store/blueprint-semantic-schema.js';
import { parseSemanticBlueprint } from '../../kernel/store/blueprint-analyzer.js';
import type { BlueprintV1, Character } from '../../kernel/store/blueprint-schema.js';
import { validateBlueprint } from '../../kernel/store/blueprint-schema.js';
import { normalizeSlots } from './agents/author/spec.js';
import type { Target } from '../../kernel/types.js';
import { getDialect } from '../../kernel/dialect/registry.js';
import { artDirectionCardOf, validateArtDirectionSpec, type ArtDirectionField } from '../../kernel/enrich/art-direction.js';
import { applyArtDirectionCards, CAMERA_ANGLE_SAFE_TERMS, type ArtDirectionRecommendation } from '../../kernel/enrichment/art-direction-apply.js';
import { extractVerbatimConstraints, withVerbatimConstraints } from './audit/verbatim.js';
import { ANIMA_TAG_BUDGET } from './audit/policy.js';
import { orchestrateCompositing } from './pipeline/index.js';
import type { CompositingDeps } from './pipeline/index.js';
import type { FallbackSearch } from './pipeline/fallback.js';
import { getSharedBgeOverlapSim } from './pipeline/vector-sim.js';
import { loadStylePresets } from '../../kernel/styles/registry.js';
import type { StylePresetV2 } from '../../kernel/styles/schema.js';

// 副作用：确保 anima 方言已注册（pack import 即注册，kernel 不负责）
import './dialect/index.js';

// persona 常量：re-export，正文零改动
import { ANIMA_SEMANTIC_PERSONA, ANIMA_SEMANTIC_RULES } from './agents/author/personas.js';
import { ENRICH_SEMANTIC_PERSONA } from './agents/enrich/index.js';
import { WRITER_PERSONA, WRITER_RULES } from './agents/writer/index.js';
import { AUDITOR_PERSONA } from './agents/auditor/index.js';
import { REPAIRER_PERSONA } from './agents/repairer/index.js';
import { CAPTAIN_PERSONA } from './agents/captain/persona.js';
import { animaEvidenceSpec } from './evidence.js';
// 副作用：注册 anima 的 intent 形态（semantic + legacy），kernel 只按 id 查表
import { animaIntentSpec } from './agents/author/spec.js';
// §14 skill-B entities and grants: importing ROLE_GRANTS also registers each role-local skill.
import type { GrantDeclaration } from '../../kernel/grants/types.js';
import { basename } from 'node:path';
import { createHopLog } from '../../kernel/team/hop-log.js';
import { ROLE_GRANTS as authorRoleGrants } from './agents/author/grants.js';
import { ROLE_GRANTS as enrichRoleGrants } from './agents/enrich/grants.js';
import { ROLE_GRANTS as writerRoleGrants } from './agents/writer/grants.js';
import { ROLE_GRANTS as auditorRoleGrants } from './agents/auditor/grants.js';
import { ROLE_GRANTS as repairerRoleGrants } from './agents/repairer/grants.js';
import { ROLE_GRANTS as captainRoleGrants } from './agents/captain/grants.js';
import { SKILL_REF as sharedSkillRef } from './agents/_shared/skill.js';
import { LIGHTING_BAN } from './dialect/index.js';
import { animaKnowledge } from './knowledge/spec.js';
import { assertAnimaResources } from './knowledge/resources.js';

/**
 * 风格预设（blueprint-depth-v2 §2.3）：模块级只读一次。registry 内部按目录缓存，
 * 但目录解析本身可能抛错（打包后 assets 不在预期位置），所以这里再包一层 fail-soft：
 * 取不到预设只让 `core.style.preset_id` 解析成 advisory，不影响任何既有出稿路径。
 */
let stylePresetsCache: readonly StylePresetV2[] | undefined;
function stylePresetsReadonly(): readonly StylePresetV2[] {
  if (stylePresetsCache === undefined) {
    try {
      stylePresetsCache = loadStylePresets().presets;
    } catch {
      stylePresetsCache = [];
    }
  }
  return stylePresetsCache;
}

const schema = (name: string, json: Readonly<Record<string, unknown>>) => ({ name, json });
const semanticSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: ['schema_version', 'media', 'core', 'subjects', 'composition', 'mood', 'negative_hints'],
  properties: {
    schema_version: { type: 'integer', const: 1 },
    media: { type: 'string', const: 'image' },
    core: {
      type: 'object',
      additionalProperties: false,
      required: ['concept', 'scene', 'style_hints'],
      properties: {
        concept: { type: 'string', minLength: 1 },
        scene: {
          type: 'object',
          additionalProperties: false,
          required: ['environment', 'time_of_day', 'weather', 'lighting_idea'],
          properties: {
            environment: { type: 'string' },
            time_of_day: { type: 'string' },
            weather: { type: 'string' },
            lighting_idea: { type: 'string' },
          },
        },
        style_hints: { type: 'array', items: { type: 'string' }, maxItems: 3 },
        style: {
          type: 'object',
          additionalProperties: false,
          properties: {
            preset_id: { type: 'string' },
            weight: { type: 'number', minimum: 0, maximum: 1000 },
            freeform: { type: 'array', items: { type: 'string' }, maxItems: 2 },
          },
        },
        lighting: {
          type: 'object',
          additionalProperties: false,
          properties: {
            key: {
              type: 'object',
              additionalProperties: false,
              properties: {
                type: { type: 'string', enum: ['directional', 'point', 'spot', 'area'] },
                quality: { type: 'string', enum: ['hard', 'soft', 'diffused', 'bounced'] },
                direction: { type: 'string', enum: ['front', 'back', 'side_left', 'side_right', 'top', 'bottom', 'three_quarter'] },
                color_temp_k: { type: 'number', minimum: 2000, maximum: 10000 },
                intensity: { type: 'number', minimum: 0, maximum: 1 },
              },
            },
            fill: {
              type: 'object',
              additionalProperties: false,
              properties: {
                ratio: { type: 'number', minimum: 1, maximum: 64 },
                direction: { type: 'string', enum: ['front', 'back', 'side_left', 'side_right', 'top', 'bottom', 'three_quarter'] },
              },
            },
            practicals: { type: 'array', items: { type: 'string' }, maxItems: 4 },
            atmosphere: { type: 'string' },
          },
        },
        palette: {
          type: 'object',
          additionalProperties: false,
          properties: {
            dominant: { type: 'array', maxItems: 3, items: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' }, hex: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } } } },
            accent: { type: 'array', maxItems: 2, items: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' }, hex: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } } } },
            temperature: { type: 'string', enum: ['warm', 'neutral', 'cool'] },
            grading_look: { type: 'string', enum: ['natural', 'teal_orange', 'bleach_bypass', 'cross_process', 'day_for_night', 'monochrome', 'sepia'] },
          },
        },
        texture: {
          type: 'object',
          additionalProperties: false,
          properties: {
            medium: { type: 'string', enum: ['photo', 'film', 'digital', 'watercolor', 'oil', 'ink', 'pencil', 'pixel', 'render_3d'] },
            grain: { type: 'number', minimum: 0, maximum: 1 },
            contrast: { type: 'number', minimum: 0, maximum: 1 },
            saturation: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
      },
    },
    subjects: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'count', 'identity', 'appearance', 'pose', 'expression'],
        properties: {
          id: { type: 'string', pattern: '^S[1-9][0-9]*$' },
          count: { type: 'integer', minimum: 1 },
          identity: { type: 'string' },
          appearance: { type: 'string' },
          pose: { type: 'string' },
          expression: { type: 'string' },
          material: {
            type: 'object',
            additionalProperties: false,
            properties: {
              surface: { type: 'string' },
              roughness: { type: 'number', minimum: 0, maximum: 1 },
              metallic: { type: 'number', minimum: 0, maximum: 1 },
            },
          },
        },
      },
    },
    composition: {
      type: 'object',
      additionalProperties: false,
      required: ['framing', 'camera_angle', 'placement'],
      properties: {
        framing: { type: 'string' },
        camera_angle: { type: 'string' },
        placement: { type: 'string' },
        camera: {
          type: 'object',
          additionalProperties: false,
          properties: {
            focal_length_mm: { type: 'number', minimum: 8, maximum: 400 },
            dof: { type: 'string', enum: ['deep', 'medium', 'shallow'] },
            bokeh: { type: 'boolean' },
          },
        },
        anchors: {
          type: 'array',
          maxItems: 6,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['subject_id', 'x', 'y', 'w', 'h'],
            properties: {
              subject_id: { type: 'string' },
              x: { type: 'number', minimum: 0, maximum: 1 },
              y: { type: 'number', minimum: 0, maximum: 1 },
              w: { type: 'number', minimum: 0, maximum: 1 },
              h: { type: 'number', minimum: 0, maximum: 1 },
            },
          },
        },
        rule: { type: 'string' },
      },
    },
    mood: { type: 'string' },
    negative_hints: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    negative: {
      type: 'object',
      additionalProperties: false,
      properties: {
        global: { type: 'array', items: { type: 'string' }, maxItems: 6 },
        style: { type: 'array', items: { type: 'string' }, maxItems: 4 },
        subject: { type: 'array', items: { type: 'string' }, maxItems: 4 },
      },
    },
    aspect_ratio: { type: 'string', enum: ['1:1', '4:3', '3:2', '16:9', '21:9', '2:3', '3:4', '9:16'] },
    verbatim_constraints: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 8 },
  },
};
const enrichSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    set: { type: 'object' },
    additions: { type: 'object' },
  },
};
const writerSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: ['tags', 'nl', 'negative'],
  properties: {
    tags: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'source_concept'], properties: { text: { type: 'string' }, source_concept: { type: 'string' } } } },
    nl: { type: 'string' },
    negative: { type: 'array', items: { type: 'string' } },
  },
};
const auditorSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'findings'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'needs_revision'] },
    findings: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['severity', 'dimension', 'problem', 'requiredFix'], properties: { severity: { type: 'string', enum: ['blocker', 'major', 'minor'] }, dimension: { type: 'string', enum: ['A', 'B', 'C', 'D', 'E', 'F'] }, problem: { type: 'string' }, requiredFix: { type: 'string' } } } },
  },
};
const captainSchema: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: ['enrich', 'draft', 'repair', 'auditor'],
  properties: {
    enrich: { type: 'object', additionalProperties: false, required: ['depth'], properties: { depth: { type: 'string', enum: ['lean', 'full'] } } },
    draft: { type: 'object', additionalProperties: false, required: ['strategy'], properties: { strategy: { type: 'string', enum: ['single', 'dual'] } } },
    repair: { type: 'object', additionalProperties: false, required: ['strategy', 'maxRounds'], properties: { strategy: { type: 'string', enum: ['local', 'rewrite', 'escalate'] }, maxRounds: { type: 'integer', enum: [1, 2] } } },
    auditor: { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { type: 'string', enum: ['off', 'fast', 'strict'] } } },
  },
};
const inputBlocks = (ctx: RoleContext): readonly DataBlock[] => [
  { tag: 'input', body: ctx.input },
];

interface SemanticPreparation {
  blueprint: SemanticBlueprint;
  missing: readonly string[];
  advisories: readonly string[];
}

function asStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function naturalizeLegacyText(value: string): string {
  return value
    .replace(/(\d+)\+?(girls?|boys?|others?)/gi, '$1 $2')
    .replace(/@([a-z0-9_]+)/gi, '$1')
    .replace(/score_(\d+)/gi, 'score $1')
    .replace(/_/g, ' ')
    .trim();
}

function countFromGenderToken(token: string | undefined): { count: number; identity?: string } {
  if (!token) return { count: 1 };
  const match = token.trim().match(/^(\d+)\+?(girls?|boys?|others?)$/i);
  if (!match) return { count: 1, identity: naturalizeLegacyText(token) };
  const identity = match[2]?.replace(/s$/i, '').toLowerCase();
  return { count: Number(match[1]), identity };
}

function parseSemantic(raw: unknown): SemanticPreparation {
  const cloned = JSON.parse(JSON.stringify(raw)) as unknown;
  const validated = validateSemanticBlueprint(cloned);
  if (!validated.ok) throw new Error(`语义蓝图校验失败：${validated.error}`);
  const parsed = parseSemanticBlueprint(JSON.stringify(validated.bp));
  return { blueprint: parsed.semantic, missing: parsed.missing, advisories: [] };
}

function semanticFromSlots(rawSlots: unknown, input: string): SemanticPreparation {
  const slots = normalizeSlots(rawSlots);
  const characters = asStrings(slots.character);
  const counts = asStrings(slots.count_gender);
  const appearances = asStrings(slots.appearance);
  const clothing = asStrings(slots.clothing);
  const poses = asStrings(slots.pose_action);
  const expressions = asStrings(slots.expression);
  const identities = characters.length > 0 ? characters : slots.subject ? [slots.subject] : [];
  const subjects: SemanticSubject[] = identities.map((identity, index) => {
    const countInfo = countFromGenderToken(counts[index] ?? (characters.length === 0 ? counts[0] : undefined));
    const appearance = [appearances[index] ?? appearances[0], clothing[index] ?? clothing[0]]
      .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
      .map(naturalizeLegacyText)
      .join(', ');
    return {
      id: `S${index + 1}`,
      count: countInfo.count,
      identity: naturalizeLegacyText(identity) || countInfo.identity || '',
      appearance,
      pose: naturalizeLegacyText(poses[index] ?? poses[0] ?? ''),
      expression: naturalizeLegacyText(expressions[index] ?? expressions[0] ?? ''),
    };
  });
  if (subjects.length === 0 && counts.length > 0) {
    const countInfo = countFromGenderToken(counts[0]);
    subjects.push({ id: 'S1', count: countInfo.count, identity: countInfo.identity ?? '', appearance: '', pose: '', expression: '' });
  }
  const scene = asStrings(slots.scene).map(naturalizeLegacyText).join(', ');
  const concept = naturalizeLegacyText(slots.subject ?? characters.join(', ') ?? '') || naturalizeLegacyText(input);
  const styleHints = [
    ...asStrings(slots.artist).map((name) => `artist-inspired style: ${naturalizeLegacyText(name)}`),
    ...asStrings(slots.detail_mood).map(naturalizeLegacyText),
  ].filter(Boolean);
  const raw: SemanticBlueprint = {
    schema_version: 1,
    media: 'image',
    core: {
      concept,
      scene: { environment: scene, time_of_day: '', weather: '', lighting_idea: '' },
      style_hints: styleHints,
    },
    subjects,
    composition: { framing: asStrings(slots.camera).map(naturalizeLegacyText).join(', '), camera_angle: '', placement: '' },
    mood: asStrings(slots.detail_mood).map(naturalizeLegacyText).join(', '),
    negative_hints: asStrings(slots.exclusions).map(naturalizeLegacyText),
    verbatim_constraints: extractVerbatimConstraints(input),
  };
  const result = parseSemantic(raw);
  return {
    ...result,
    advisories: ['legacy_slots_projected_to_semantic_blueprint'],
  };
}

function semanticFromBlueprintV1(blueprint: BlueprintV1, input: string): SemanticPreparation {
  if (blueprint.media !== 'image') throw new Error(`Anima 仅支持 image BlueprintV1，收到 ${blueprint.media}`);
  const image = blueprint.media_layer.image;
  const countTokens = image?.count_gender ?? [];
  const subjects: SemanticSubject[] = (blueprint.core.characters ?? []).map((character, index) => {
    const countInfo = countFromGenderToken(countTokens[index]);
    const anchors = character.appearance_anchors.map(naturalizeLegacyText);
    const appearance = [...anchors, ...asStrings(character.props).map(naturalizeLegacyText)]
      .filter(Boolean)
      .join(', ');
    return {
      id: character.id || `S${index + 1}`,
      count: countInfo.count,
      identity: naturalizeLegacyText(character.name ?? countInfo.identity ?? character.id),
      appearance,
      pose: naturalizeLegacyText(image?.pose_action?.[index] ?? image?.pose_action?.[0] ?? ''),
      expression: naturalizeLegacyText(image?.expression?.[index] ?? image?.expression?.[0] ?? ''),
    };
  });
  const style = blueprint.core.style;
  const styleHints = [style?.base, style?.theme, style?.palette, ...(style?.artist_hints ?? []).map((name) => `artist-inspired style: ${naturalizeLegacyText(name)}`)]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    .map(naturalizeLegacyText);
  const coreScene = blueprint.core.scene;
  const raw: SemanticBlueprint = {
    schema_version: 1,
    media: 'image',
    core: {
      concept: naturalizeLegacyText(blueprint.core.concept),
      scene: {
        environment: naturalizeLegacyText(coreScene?.environment ?? ''),
        time_of_day: naturalizeLegacyText(coreScene?.time ?? ''),
        weather: naturalizeLegacyText(coreScene?.atmosphere ?? ''),
        lighting_idea: naturalizeLegacyText(coreScene?.lighting ?? ''),
      },
      style_hints: styleHints,
    },
    subjects,
    composition: {
      framing: naturalizeLegacyText(blueprint.core.composition?.join(', ') ?? ''),
      camera_angle: naturalizeLegacyText(image?.camera_angle ?? ''),
      placement: '',
    },
    mood: naturalizeLegacyText(blueprint.core.emotion ?? ''),
    negative_hints: blueprint.core.negative.map((item) => naturalizeLegacyText([item.target, item.attribute].filter(Boolean).join(': '))),
    verbatim_constraints: extractVerbatimConstraints(input),
  };
  return parseSemantic(raw);
}

function semanticToBlueprintV1(blueprint: SemanticBlueprint, rating: Rating): { blueprint: BlueprintV1; advisories: string[] } {
  const advisories: string[] = [];
  const characters: Character[] = blueprint.subjects.map((subject) => ({
    id: subject.id,
    name: subject.identity,
    appearance_anchors: [subject.appearance, subject.pose, subject.expression, subject.count > 1 ? `group of ${subject.count}` : ''].filter(Boolean),
    continuity_lock: true,
  }));
  if (blueprint.subjects.some((subject) => subject.count > 1)) advisories.push('semantic_subject_count_projected_to_appearance_anchor');
  const styleText = blueprint.core.style_hints.join(', ');
  const v1: BlueprintV1 = {
    schema_version: 1,
    media: 'image',
    core: {
      concept: blueprint.core.concept,
      rating,
      ...(characters.length > 0 ? { characters } : {}),
      scene: {
        environment: blueprint.core.scene.environment,
        time: blueprint.core.scene.time_of_day,
        lighting: blueprint.core.scene.lighting_idea,
        atmosphere: blueprint.core.scene.weather,
      },
      ...(styleText ? { style: { base: styleText } } : {}),
      emotion: blueprint.mood,
      composition: [blueprint.composition.framing, blueprint.composition.camera_angle, blueprint.composition.placement].filter(Boolean),
      negative: blueprint.negative_hints.map((target) => ({ target, severity: 'soft' as const })),
      ...(blueprint.verbatim_constraints?.length ? { narrative: blueprint.verbatim_constraints.join('\\n') } : {}),
    },
    media_layer: {
      image: {
        camera_angle: blueprint.composition.camera_angle,
        pose_action: blueprint.subjects.map((subject) => subject.pose).filter(Boolean),
        expression: blueprint.subjects.map((subject) => subject.expression).filter(Boolean),
        scene_anchors: [blueprint.core.scene.environment, blueprint.core.scene.time_of_day, blueprint.core.scene.weather].filter(Boolean),
      },
    },
  };
  const checked = validateBlueprint(v1);
  if (!checked.ok) throw new Error(`语义蓝图无法持久化为 BlueprintV1：${checked.errors.join('; ')}`);
  advisories.push('semantic_blueprint_saved_as_blueprint_v1');
  return { blueprint: checked.value, advisories };
}

function applySemanticArtDirection(
  blueprint: SemanticBlueprint,
  spec: Readonly<Record<string, string>>,
): { blueprint: SemanticBlueprint; recommendations: ArtDirectionRecommendation[]; advisories: string[] } {
  const checkedSpec = validateArtDirectionSpec({ ...spec });
  if (checkedSpec) throw new Error(checkedSpec);
  const next = structuredClone(blueprint);
  const recommendations: ArtDirectionRecommendation[] = [];
  const advisories: string[] = [];
  const append = (before: string, values: readonly string[], separator = '; '): string => [before, ...values].filter(Boolean).join(separator);
  for (const [fieldRaw, id] of Object.entries(spec)) {
    const field = fieldRaw as ArtDirectionField;
    const card = artDirectionCardOf(field, id);
    if (!card) continue;
    if (field === 'perspective') {
      const safe = card.tags.filter((tag) => CAMERA_ANGLE_SAFE_TERMS.includes(tag));
      const dropped = card.tags.filter((tag) => !CAMERA_ANGLE_SAFE_TERMS.includes(tag));
      if (safe.length) next.composition.camera_angle = append(next.composition.camera_angle, safe.slice(0, 1), ', ');
      if (dropped.length) advisories.push(`art_direction_dropped:perspective:${id}:${dropped.join(',')}`);
    } else if (field === 'composition') {
      next.composition.placement = append(next.composition.placement, card.tags);
    } else if (field === 'lighting') {
      const safe = card.tags.filter((tag) => !LIGHTING_BAN.some((term) => tag.toLowerCase().includes(term)));
      const dropped = card.tags.filter((tag) => LIGHTING_BAN.some((term) => tag.toLowerCase().includes(term)));
      next.core.scene.lighting_idea = append(next.core.scene.lighting_idea, safe);
      if (dropped.length) advisories.push(`art_direction_dropped:lighting:${id}:${dropped.join(',')}`);
    } else if (field === 'color') {
      recommendations.push({ field, cardId: id, reason: '调用方显式指定的色彩推荐先验；由 S2 扩写安全吸收' });
    } else if (field === 'motion') {
      if (next.subjects.length > 0) {
        const first = next.subjects[0];
        if (first) next.subjects[0] = { ...first, pose: append(first.pose, card.tags) };
      } else {
        recommendations.push({ field, cardId: id, reason: '没有显式主体；保留为 S2 构图能量推荐，不创建虚构主体' });
      }
    }
    advisories.push(`art_direction_applied:${field}:${id}`);
  }
  const parsed = parseSemantic(next);
  return { blueprint: parsed.blueprint, recommendations, advisories: [...advisories, ...parsed.advisories] };
}

function semanticFromIntentDraft(draft: PackIntentDraft, input: string): SemanticPreparation {
  if (draft.semantic !== undefined) {
    const parsed = parseSemantic(draft.semantic);
    return {
      ...parsed,
      missing: [...new Set([...parsed.missing, ...(draft.missing ?? [])])],
    };
  }
  if (draft.blueprint !== undefined) {
    const parsed = semanticFromBlueprintV1(draft.blueprint, input);
    return { ...parsed, missing: [...new Set([...parsed.missing, ...(draft.missing ?? [])])] };
  }
  if (draft.slots !== undefined) {
    const parsed = semanticFromSlots(draft.slots, input);
    return { ...parsed, missing: [...new Set([...parsed.missing, ...(draft.missing ?? [])])] };
  }
  throw new Error('Anima intent 没有返回 semantic、BlueprintV1 或 legacy slots');
}

function artDirectionStrings(raw: Readonly<Record<string, unknown>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (typeof value !== 'string') throw new Error(`art_direction.${key} 必须是字符串`);
    out[key] = value;
  }
  const error = validateArtDirectionSpec(out);
  if (error) throw new Error(error);
  return out;
}

function failedOutcome(rule: string, detail: string, advisories: readonly string[] = []): PackOutcome<AnimaResult> {
  const gate = { rule, target: 'anima', severity: 'critical' as const, detail, source: 'packs/anima' };
  const stage: StageResult = {
    ok: false,
    result: {},
    gates: [gate],
    advisories: [...advisories],
    assumptions: [],
    targetSlotHint: 't2i.prompt',
  };
  return {
    ok: false,
    status: 'failed',
    result: { positive: '', negative: '' },
    authorRecord: { stage, topLevel: { phase_status: 'failed' }, repairRounds: 0, enrich: 0 },
    gates: [gate],
    advisories: [...advisories],
  };
}

const sharedSkillGrant = {
  kind: 'pack-skill' as const,
  ref: sharedSkillRef,
  scope: 'pack' as const,
  declaredBy: 'anima',
  inject: 'always' as const,
  reason: 'Anima shared skill: preserve intent; deterministic pack code owns ordering and validation',
};

/** Role declarations are the single source consumed by the grant resolver at activation. */
const roleGrantSurface = (role: GrantDeclaration): Pick<AgentTeam['roles'][string], 'tools' | 'skills'> => ({
  ...(role.tools ? { tools: role.tools } : {}),
  skills: [...(role.skills ?? []), sharedSkillGrant],
});

/** anima 5 角色（P0 基线，见裁定文档裁定一）。 */
export const animaTeam: AgentTeam = {
  roles: {
    author: {
      id: 'author',
      name: 'pm-author',
      persona: ANIMA_SEMANTIC_PERSONA,
      outputSchema: schema('SemanticBlueprintV1', semanticSchema),
      blocks: inputBlocks,
      rules: [ANIMA_SEMANTIC_RULES],
      ...roleGrantSurface(authorRoleGrants),
    },
    enrich: {
      id: 'enrich',
      name: 'pm-enrich',
      persona: ENRICH_SEMANTIC_PERSONA,
      outputSchema: schema('SemanticEnrichPatch', enrichSchema),
      blocks: inputBlocks,
      rules: ['只补美学维度，白名单字段；失败原样返回，永不抛错'],
      ...roleGrantSurface(enrichRoleGrants),
    },
    writer: {
      id: 'writer',
      name: 'pm-writer',
      persona: WRITER_PERSONA,
      outputSchema: schema('CompositingDraft', writerSchema),
      blocks: inputBlocks,
      rules: [WRITER_RULES],
      ...roleGrantSurface(writerRoleGrants),
    },
    auditor: {
      id: 'auditor',
      name: 'pm-auditor',
      persona: AUDITOR_PERSONA,
      outputSchema: schema('AuditorVerdict', auditorSchema),
      blocks: inputBlocks,
      rules: ['内部台账：verdict/severity 枚举由解析层归一化吸收；auditor 每轮必跑'],
      ...roleGrantSurface(auditorRoleGrants),
    },
    repairer: {
      id: 'repairer',
      name: 'pm-repairer',
      persona: REPAIRER_PERSONA,
      outputSchema: schema('RepairDraft', writerSchema),
      blocks: inputBlocks,
      rules: ['整篇修复；第 4 块为 violations'],
      ...roleGrantSurface(repairerRoleGrants),
    },
    captain: {
      id: 'captain',
      name: 'pm-captain',
      persona: CAPTAIN_PERSONA,
      outputSchema: schema('CaptainPlanV1', captainSchema),
      blocks: inputBlocks,
      rules: ['行为边界与输出契约见 persona 与 task；此处不再复述。'],
      ...roleGrantSurface(captainRoleGrants),
    },
  },
};

export interface AnimaResult {
  positive: string;
  negative: string;
  /**
   * 编排后的语义蓝图（v1）。§8：tools 层装信封时需要 designNotes 用的主体/场景，
   * 但工具层不认识 SemanticBlueprint 的内部形状——由 pack 把它放进 result 里带出去。
   */
  blueprint?: SemanticBlueprint;
  clarify_questions?: readonly string[];
}

const animaPack: ModelPack<AnimaResult> = {
  id: 'anima',
  label: 'Anima 图像提示词',
  status: 'ready',
  assertReady() {
    const check = assertAnimaResources();
    if (!check.ok) throw new Error(`anima pack resource check failed: ${check.reason}`);
  },
  get dialect() {
    const d = getDialect('anima' as Target);
    if (!d) throw new Error('anima 方言未注册：pack 导入应触发副作用注册');
    return d;
  },
  agents: animaTeam,

  /**
   * 评审证据规格（§5.3 / §7：证据适配器归 pack，kernel 只装配）。
   * anima 的 rubric 声明 `evidenceTools: ['catalog','aesthetics']`，
   * catalog 适配器由 `src/packs/anima/evidence.ts` 提供。
   */
  evidenceSpec: animaEvidenceSpec,

  /**
   * 部署禁令（§7：kernel 只认名字列表，词表由 pack 声明）。
   * camera-anima 部署约束：光照渲染由 LoRA 承接，扩写/修复侧不得产出这些词——
   * 否则触发 `lighting_term_banned` critical，进修正环后不收敛（真实会话 gen_1789459886481）。
   */
  deploymentBans: LIGHTING_BAN,

  /**
   * 知识层访问器（§5.3 / §8.2）：catalog_search / catalog_build / catalog_relations /
   * catalog_artist_add 四个工具经它取词表面，不再直接 import 本 pack 的 knowledge/*。
   */
  knowledge: animaKnowledge,

  /** 风格预设目录（相对 assets/packs/anima/，§5.1）。 */
  styles: { dir: 'styles' },

  async run(input: PackInput, deps: PackDeps): Promise<PackOutcome<AnimaResult>> {
    const cancel = createCancelGuard(deps.signal, 'Anima pack.run');
    const execute = async (): Promise<PackOutcome<AnimaResult>> => {
      cancel.throwIfCancelled();
      const author = deps.author;
      if (!author) return failedOutcome('author_services_unavailable', 'anima pack.run 缺少通用 author services');
      const userInput = input.input?.trim() ?? '';
      const rating = input.rating ?? 'safe';
      if (!userInput && input.blueprint === undefined && !input.blueprintId) {
        return failedOutcome('intent_input_missing', 'Anima 需要文本输入或已验证的蓝图');
      }

      let requestedArtDirection: Record<string, string>;
      try {
        requestedArtDirection = artDirectionStrings(input.artDirection);
      } catch (error) {
        return failedOutcome('art_direction_invalid', error instanceof Error ? error.message : String(error));
      }

      const advisories: string[] = [];
      let preparation: SemanticPreparation | undefined;
      const colorRecommendations: ArtDirectionRecommendation[] = [];
      let storedBlueprint: BlueprintV1 | undefined;
      const storeId = input.blueprintId ?? input.generationId;

      if (input.blueprintId) {
        if (input.blueprint !== undefined) {
          return failedOutcome('blueprint_input_ambiguous', '不能同时提供 blueprintId 和内存 blueprint');
        }
        if (!author.loadBlueprint || !author.analyzeBlueprintIncremental || !author.saveBlueprint) {
          return failedOutcome('blueprint_services_unavailable', 'blueprintId 需要 load/analyze/save BlueprintV1 服务');
        }
        const previous = author.loadBlueprint(input.blueprintId);
        if (!previous) return failedOutcome('blueprint_not_found', `未找到 blueprintId=${input.blueprintId}`);
        try {
          const updated = await cancel.race(author.analyzeBlueprintIncremental(previous, userInput, deps.signal));
          const checked = validateBlueprint(updated);
          if (!checked.ok) return failedOutcome('blueprint_update_invalid', checked.errors.join('; '));
          storedBlueprint = checked.value;
          if (Object.keys(requestedArtDirection).length > 0) {
            const directed = applyArtDirectionCards(storedBlueprint, requestedArtDirection);
            storedBlueprint = directed.blueprint;
            colorRecommendations.push(...directed.colorRecommendations);
            advisories.push(...directed.advisories);
          }
          preparation = semanticFromBlueprintV1(storedBlueprint, userInput);
        } catch (error) {
          if (error instanceof CallerCancelledError) throw error;
          return failedOutcome('blueprint_update_failed', error instanceof Error ? error.message.slice(0, 240) : String(error));
        }
      } else if (input.blueprint !== undefined) {
        const supplied = JSON.parse(JSON.stringify(input.blueprint)) as unknown;
        const stored = validateBlueprint(supplied);
        if (stored.ok) {
          storedBlueprint = stored.value;
          try {
            if (Object.keys(requestedArtDirection).length > 0) {
              const directed = applyArtDirectionCards(storedBlueprint, requestedArtDirection);
              storedBlueprint = directed.blueprint;
              colorRecommendations.push(...directed.colorRecommendations);
              advisories.push(...directed.advisories);
            }
            preparation = semanticFromBlueprintV1(storedBlueprint, userInput);
          } catch (error) {
            return failedOutcome('blueprint_input_invalid', error instanceof Error ? error.message.slice(0, 240) : String(error));
          }
        } else {
          try {
            preparation = parseSemantic(supplied);
            if (Object.keys(requestedArtDirection).length > 0) {
              const directed = applySemanticArtDirection(preparation.blueprint, requestedArtDirection);
              preparation = { ...preparation, blueprint: directed.blueprint };
              colorRecommendations.push(...directed.recommendations);
              advisories.push(...directed.advisories);
            }
          } catch (error) {
            return failedOutcome('blueprint_input_invalid', error instanceof Error ? error.message.slice(0, 240) : String(error));
          }
        }
      } else {
        if (!author.runIntent) return failedOutcome('intent_service_unavailable', 'anima pack.run 缺少 runIntent service');
        const semanticIntent = animaIntentSpec.semantic;
        if (!semanticIntent) return failedOutcome('intent_spec_unavailable', 'Anima semantic intent spec 未注册');
        const baseRequest: PackIntentRequest = {
          target: 'anima',
          input: userInput,
          rating,
          outputLang: 'en',
          round: 0,
          ...(input.variant ? { variant: input.variant } : {}),
          ...(input.formFields ? { formFields: input.formFields } : {}),
          ...(input.styleId ? { styleId: input.styleId } : {}),
          ...(input.conformity !== undefined ? { conformity: input.conformity } : {}),
          ...(input.judgeMode ? { judgeMode: input.judgeMode } : {}),
          ...(input.clarify ? { clarify: input.clarify } : {}),
          blueprintMode: true,
          blueprintExpectedMedia: 'image',
          compositingMode: true,
          persona: semanticIntent.persona,
          schema: semanticIntent.schema,
          ...(Object.keys(requestedArtDirection).length > 0 ? { artDirection: requestedArtDirection } : {}),
        };
        let lastError: unknown;
        for (let round = 0; round < 2; round++) {
          cancel.throwIfCancelled();
          try {
            const draft = await cancel.race(author.runIntent({
              ...baseRequest,
              round,
              ...(round > 0 ? { feedback: `上一轮意图蓝图不符合 semantic schema：${lastError instanceof Error ? lastError.message : String(lastError)}。请严格输出完整 SemanticBlueprint JSON。` } : {}),
            }));
            if (input.clarify === 'ask' && draft.clarify_questions?.length) {
              const questions = [...draft.clarify_questions];
              const stage: StageResult = {
                ok: true,
                result: { clarify_questions: questions },
                gates: [],
                advisories: [],
                assumptions: [],
                targetSlotHint: 't2i.prompt',
              };
              return {
                ok: true,
                status: 'awaiting_approval',
                checkpoint: { clarify_questions: questions },
                result: { positive: '', negative: '', clarify_questions: questions },
                authorRecord: { stage, topLevel: { clarify_questions: questions }, repairRounds: 0, enrich: 0 },
                gates: [],
                advisories: [],
              };
            }
            preparation = semanticFromIntentDraft(draft, userInput);
            break;
          } catch (error) {
            if (error instanceof CallerCancelledError) throw error;
            lastError = error;
            const message = error instanceof Error ? error.message : String(error);
            if (message.includes('transport_unavailable') || round === 1) break;
          }
        }
        if (!preparation) {
          return failedOutcome('intent_failed', `Anima intent 未得到可用蓝图：${lastError instanceof Error ? lastError.message.slice(0, 200) : String(lastError)}`);
        }
        if (Object.keys(requestedArtDirection).length > 0) {
          const directed = applySemanticArtDirection(preparation.blueprint, requestedArtDirection);
          preparation = { ...preparation, blueprint: directed.blueprint };
          colorRecommendations.push(...directed.recommendations);
          advisories.push(...directed.advisories);
        }
      }

      if (!preparation) return failedOutcome('intent_failed', 'Anima intent 没有生成语义蓝图');
      advisories.push(...preparation.advisories, ...preparation.missing.map((field) => `blueprint_missing:${field}`));
      const blueprint = withVerbatimConstraints(preparation.blueprint, extractVerbatimConstraints(userInput));
      const judgeMode = input.judgeMode ?? 'fast';
      const captainContext: CaptainContext = {
        input: userInput,
        rating,
        judgeModeExplicit: input.judgeModeExplicit,
        judgeMode,
        form: 'semantic',
        missingCount: preparation.missing.length,
      };
      let captainResolved: ResolvedCaptainPlan;
      if (input.captain === 'off' || !shouldRunCaptain(captainContext, input.captain ?? 'auto')) {
        captainResolved = { plan: null, source: 'fallback', reason: input.captain === 'off' ? 'captain_disabled' : 'captain_not_needed' };
      } else {
        try {
          if (author.runCaptain && (deps.hasAgent?.('captain') ?? true)) {
            captainResolved = await cancel.race(author.runCaptain(captainContext, 'captain'));
          } else {
            const captainRunner = deps.runAgent && (deps.hasAgent?.('captain') ?? true)
              ? (taskText: string) => cancel.race(deps.runAgent!('captain', taskText))
              : undefined;
            captainResolved = await cancel.race(resolveCaptainPlan(captainRunner, captainContext));
          }
        } catch (error) {
          if (error instanceof CallerCancelledError) throw error;
          captainResolved = await resolveCaptainPlan(undefined, captainContext);
          advisories.push(`captain_fallback:${error instanceof Error ? error.message.slice(0, 120) : String(error)}`);
        }
      }
      const basePlan = captainResolved.plan ?? fallbackPlan(captainContext);
      const effectivePlan = {
        ...basePlan,
        enrich: { depth: input.enrich === false ? 'lean' as const : basePlan.enrich.depth },
        auditor: { mode: input.judgeMode === 'off' ? 'off' as const : basePlan.auditor.mode },
      };
      const captainAdvisories = captainResolved.plan ? planDeferredAdvisories(captainResolved.plan) : [];
      if (effectivePlan.auditor.mode === 'strict' && judgeMode !== 'strict') {
        captainAdvisories.push('captain_review_strict_degraded:compositing 管线无对抗修正轮，strict 按 fast 语义执行（auditor 保持开启）');
      }
      // 每一跳的正文落成盘上产物（front matter 与校验和由宿主算），board.md 逐跳记录。
      // 控制流仍由本 pack 自己写：audit↔repair 是真循环，直链协调器表达不了「修完再审」。
      const hopLog = deps.runDir
        ? await createHopLog({ runDir: deps.runDir, run: basename(deps.runDir), pack: 'anima' })
        : undefined;
      const hopOf: Record<string, number> = { enrich: 2, writer: 3, auditor: 4, repairer: 5 };
      const rounds = new Map<string, number>();
      const roleRunner = (roleId: string): ((taskText: string) => Promise<string>) | undefined => {
        if (!deps.runAgent || (deps.hasAgent?.(roleId) === false)) return undefined;
        const hop = hopOf[roleId];
        return async (taskText) => {
          const startedAt = Date.now();
          const round = (rounds.get(roleId) ?? 0) + 1;
          rounds.set(roleId, round);
          try {
            const text = await cancel.race(deps.runAgent!(roleId, taskText));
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
      const catalog = animaKnowledge.catalog;
      if (!catalog) return failedOutcome('catalog_unavailable', 'Anima pack knowledge catalog is unavailable');
      const catalogSearch: FallbackSearch = (query) => catalog.searchSync(query, { mode: 'auto' })
        .filter((hit) => hit.match_type === 'canonical' || hit.match_type === 'alias')
        .map((hit) => ({ prompt_form: hit.prompt_form, match_type: hit.match_type, usage_count: hit.usage_count }));
      const vector = getSharedBgeOverlapSim();
      const oDeps: CompositingDeps = {
        search: catalogSearch,
        verifyTag: (tag) => ['canonical', 'alias'].includes(catalog.classify(tag)),
        ...(roleRunner('enrich') ? { enrichRunner: roleRunner('enrich') } : {}),
        ...(roleRunner('writer') ? { writerRunner: roleRunner('writer') } : {}),
        ...(roleRunner('auditor') && effectivePlan.auditor.mode !== 'off' ? { auditorRunner: roleRunner('auditor') } : {}),
        ...(roleRunner('repairer') && input.judgeRepair !== false ? { repairRunner: roleRunner('repairer') } : {}),
        vectorSim: vector.sim,
        vectorPrewarm: (nl, tags) => cancel.race(vector.prewarm(nl, tags)),
        stylePresets: stylePresetsReadonly(),
      };
      const maxCorrections = input.judgeRepair === false ? 0 : Math.min(2, effectivePlan.repair.maxRounds);
      const outcome = await cancel.race(orchestrateCompositing(blueprint, rating, oDeps, {
        maxCorrections,
        minTags: ANIMA_TAG_BUDGET.min,
        plan: effectivePlan,
        recommendations: colorRecommendations,
      }));
      const stageGates: AuditGate[] = outcome.gates.map((gate) => ({
        rule: gate.rule,
        severity: gate.severity,
        detail: gate.detail,
        source: gate.source,
        target: 'anima',
      }));
      const combinedAdvisories = [...new Set([...advisories, ...captainAdvisories, ...outcome.advisories])];
      const stage: StageResult = {
        ok: outcome.ok,
        result: { positive: outcome.positive, negative: outcome.negative },
        gates: stageGates,
        advisories: combinedAdvisories,
        assumptions: [],
        targetSlotHint: 't2i.prompt',
        judgeFeedback: [...outcome.auditorFeedback],
        trace: { stages: outcome.trace } as StageResult['trace'],
      };
      let savedBlueprintId: string | undefined;
      if (storeId && author.saveBlueprint) {
        try {
          const persisted = semanticToBlueprintV1(outcome.v1, rating);
          await cancel.race(author.saveBlueprint(storeId, persisted.blueprint));
          savedBlueprintId = storeId;
          advisories.push(...persisted.advisories);
        } catch (error) {
          if (error instanceof CallerCancelledError) throw error;
          advisories.push(`blueprint_save_failed:${error instanceof Error ? error.message.slice(0, 120) : String(error)}`);
        }
      } else if (storeId) {
        advisories.push('blueprint_save_unavailable:settings-backed store not configured');
      }
      const finalAdvisories = [...new Set([...stage.advisories, ...advisories])];
      const finalStage: StageResult = { ...stage, advisories: finalAdvisories };
      const captainRecord = captainResolved.plan
        ? { source: captainResolved.source, plan: captainResolved.plan }
        : { source: captainResolved.source, reason: captainResolved.reason ?? 'captain_not_needed', effectivePlan };
      const packGates: PackGate[] = stageGates.map((gate) => ({ ...gate, source: gate.source ?? 'packs/anima/audit' }));
      return {
        ok: outcome.ok,
        status: outcome.ok ? 'completed' : 'failed',
        result: { positive: outcome.positive, negative: outcome.negative, blueprint: outcome.v1 },
        authorRecord: {
          stage: finalStage,
          topLevel: {
            phase_status: outcome.ok ? 'completed' : 'failed',
            quality: outcome.quality,
            captain: captainRecord,
            ...(outcome.auditor !== undefined ? { auditor: outcome.auditor } : {}),
            ...(savedBlueprintId ? { blueprint_id: savedBlueprintId } : {}),
            fallbackUsed: outcome.fallbackUsed,
          },
          repairRounds: outcome.corrections,
          enrich: effectivePlan.enrich.depth === 'lean' ? 0 : 1,
          repaired: outcome.corrections > 0,
        },
        gates: packGates,
        advisories: finalAdvisories,
        trace: outcome.trace,
      };
    };

    try {
      return await cancel.race(execute());
    } catch (error) {
      if (error instanceof CallerCancelledError) throw error;
      return failedOutcome('anima_pack_failed', error instanceof Error ? error.message.slice(0, 240) : String(error));
    } finally {
      cancel.dispose();
    }
  },
};

export default animaPack;
