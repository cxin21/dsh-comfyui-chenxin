/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/repairer/skill.ts";
export const SKILL_CONTENT = "# Anima repair\n\nThe violation list, tool budget, repair discipline and output contract live in your task: follow them as written. Patch only what the list names, keep every unmentioned field and verbatim user phrase intact, and return the same writer JSON shape.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
