/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/author/skill.ts";
export const SKILL_CONTENT = "# Intent blueprint\n\nExtract the user intent into the requested blueprint schema. Preserve named subjects, actions, quoted text and exclusions verbatim. Record optional unknowns explicitly as null with missing entries; return required-field failures for clarification. Return only the contracted JSON object.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
