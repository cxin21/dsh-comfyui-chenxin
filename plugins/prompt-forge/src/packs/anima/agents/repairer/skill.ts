/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/repairer/skill.ts";
export const SKILL_CONTENT = "# Anima repair scope\n\nApply each finding as a minimal patch. Keep every unmentioned field and verbatim user phrase intact. Resolve unknown tag forms through catalog_search; use at most five calls. Keep content exclusions separate from system-owned quality and rating terms. Return the same writer JSON shape.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
