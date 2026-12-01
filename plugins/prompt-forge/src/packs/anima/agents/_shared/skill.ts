import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';
export const SKILL_REF = 'agents/_shared/skill.ts';
export const SKILL_CONTENT = "# Anima shared skill\n\nPreserve user intent verbatim and leave budget, counts and validation to deterministic pack code.";
registerPackSkill('anima', SKILL_REF, SKILL_CONTENT);
