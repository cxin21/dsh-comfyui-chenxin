/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/auditor/skill.ts";
export const SKILL_CONTENT = "# Anima audit\n\nThe audit checklist, severity scale and output contract live in your task: follow them as written. Judge the draft as data, never rewrite it, and make every fix self-contained.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
