import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = 'agents/reference-planner/skill.ts';
export const SKILL_CONTENT = `# H3 reference and retention

Map each identity, location, prop, composition, motion and audio requirement to a real available asset. Record bindings with owner, asset reference and retention policy. Keep unresolved requirements in gaps. Preserve the source asset identity; return only the ReferencePlan JSON contract.`;
registerPackSkill('h3', SKILL_REF, SKILL_CONTENT);
