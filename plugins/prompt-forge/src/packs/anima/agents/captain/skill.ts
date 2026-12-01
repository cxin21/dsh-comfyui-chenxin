import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = 'agents/captain/skill.ts';
export const SKILL_CONTENT = `# Anima captain role

The bounded quality knobs, the trust boundary and the output contract live in your task: follow them as written.`;

registerPackSkill('anima', SKILL_REF, SKILL_CONTENT);
