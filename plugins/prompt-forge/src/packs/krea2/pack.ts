import type { ModelPack } from '../../kernel/pack/types.js';
import { getDialect } from '../../kernel/dialect/registry.js';
import type { KnowledgeSpec } from '../../kernel/pack/knowledge-spec.js';
import { kreaDialect, KREA_CAPABILITIES, compileKrea } from './dialect/index.js';
import { auditKrea } from './audit/index.js';
import { kreaTeam } from './agents/index.js';
import { krea2Knowledge, KREA2_PROMPT_NOTES } from './knowledge/index.js';
import { KREA2_WRITER_SKILL } from './skills/index.js';
import { KREA2_TEAM, runKreaPipeline, type KreaResult } from './pipeline/index.js';

const knowledge: KnowledgeSpec = krea2Knowledge;

/** Prompt authoring dialect only. This pack does not submit to or render with Krea. */
export const krea2Pack: ModelPack<KreaResult> = {
  id: 'krea2',
  label: 'Krea 2',
  status: 'ready',
  dialect: kreaDialect,
  agents: kreaTeam,
  team: KREA2_TEAM,
  knowledge,
  async run(input, deps) {
    return runKreaPipeline(input, deps);
  },
  assertReady() {
    if (kreaDialect.id !== 'krea2' || getDialect('krea2') !== kreaDialect || !kreaDialect.compile || !kreaDialect.normalize || !kreaDialect.audit) {
      throw new Error('Krea 2 pack dialect is incomplete.');
    }
    if (!Array.isArray(KREA2_PROMPT_NOTES) || KREA2_PROMPT_NOTES.length < 4 || !Array.isArray(KREA2_WRITER_SKILL) || KREA2_WRITER_SKILL.length < 4) {
      throw new Error('Krea 2 pack authoring knowledge or writer procedure is missing.');
    }
    const writer = kreaTeam.roles.writer;
    if (!writer || writer.id !== 'writer' || !writer.persona.trim() || !writer.rules.length || writer.outputSchema.name !== 'KreaPromptText') {
      throw new Error('Krea 2 pack writer role is incomplete.');
    }
    if (KREA_CAPABILITIES.media_targets[0] !== 'image' || KREA_CAPABILITIES.supports_audio || KREA_CAPABILITIES.supports_dialogue || KREA_CAPABILITIES.native_negative) {
      throw new Error('Krea 2 pack capability declaration is inconsistent with still-image prompt authoring.');
    }
    const hopRoles = KREA2_TEAM.hops.map((hop) => hop.role);
    if (hopRoles.length === 0 || hopRoles.some((role) => kreaTeam.roles[role] === undefined)) {
      throw new Error('Krea 2 pack team plan references a role the pack does not declare.');
    }
    const smoke = compileKrea({ prompt: 'readiness check', options: { aspectRatio: '4:3', seed: 7 } });
    if (smoke.text !== 'readiness check' || auditKrea(smoke).some((gate) => gate.severity === 'critical')) {
      throw new Error('Krea 2 pack compiler/audit invariants failed.');
    }
  },
};

export default krea2Pack;
