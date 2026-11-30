import type { ModelPack } from '../../kernel/pack/types.js';
import { getDialect } from '../../kernel/dialect/registry.js';
import type { KnowledgeSpec } from '../../kernel/pack/knowledge-spec.js';
import { midjourneyDialect, MIDJOURNEY_CAPABILITIES, compileMidjourney } from './dialect/index.js';
import { auditMidjourney } from './audit/index.js';
import { midjourneyTeam } from './agents/index.js';
import { midjourneyKnowledge, MIDJOURNEY_PROMPT_NOTES } from './knowledge/index.js';
import { MIDJOURNEY_WRITER_SKILL } from './skills/index.js';
import { runMidjourneyPipeline, type MidjourneyResult } from './pipeline/index.js';

const knowledge: KnowledgeSpec = midjourneyKnowledge;

/** Prompt authoring dialect only. This pack does not submit to or render with Midjourney. */
export const midjourneyPack: ModelPack<MidjourneyResult> = {
  id: 'midjourney',
  label: 'Midjourney',
  profileTargets: { pe_train_midjourney: ['mj'] },
  status: 'ready',
  dialect: midjourneyDialect,
  agents: midjourneyTeam,
  knowledge,
  async run(input, deps) {
    return runMidjourneyPipeline(input, deps);
  },
  assertReady() {
    if (midjourneyDialect.id !== 'midjourney' || getDialect('midjourney') !== midjourneyDialect || !midjourneyDialect.compile || !midjourneyDialect.normalize || !midjourneyDialect.audit) {
      throw new Error('Midjourney pack dialect is incomplete.');
    }
    if (!Array.isArray(MIDJOURNEY_PROMPT_NOTES) || MIDJOURNEY_PROMPT_NOTES.length < 4 || !Array.isArray(MIDJOURNEY_WRITER_SKILL) || MIDJOURNEY_WRITER_SKILL.length < 4) {
      throw new Error('Midjourney pack authoring knowledge or writer procedure is missing.');
    }
    const writer = midjourneyTeam.roles.writer;
    if (!writer || writer.id !== 'writer' || !writer.persona.trim() || !writer.rules.length || writer.outputSchema.name !== 'MidjourneyPromptText') {
      throw new Error('Midjourney pack writer role is incomplete.');
    }
    if (MIDJOURNEY_CAPABILITIES.media_targets[0] !== 'image' || MIDJOURNEY_CAPABILITIES.supports_audio || MIDJOURNEY_CAPABILITIES.supports_dialogue) {
      throw new Error('Midjourney pack capability declaration is inconsistent with still-image prompt authoring.');
    }
    const smoke = compileMidjourney({ prompt: 'readiness check', options: { aspectRatio: '16:9', seed: 7 } });
    if (smoke.text !== 'readiness check --ar 16:9 --seed 7' || auditMidjourney(smoke).some((gate) => gate.severity === 'critical')) {
      throw new Error('Midjourney pack compiler/audit invariants failed.');
    }
  },
};

export default midjourneyPack;
