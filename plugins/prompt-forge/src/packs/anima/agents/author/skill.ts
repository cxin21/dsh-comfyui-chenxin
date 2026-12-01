/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/author/skill.ts";
export const SKILL_CONTENT = "# Intent blueprint\n\nTurn the user intent into one SemanticBlueprint JSON for a single still image. Keep every named subject, action, quoted phrase and exclusion verbatim. When the intent says nothing about an optional section, emit an empty array or omit the key; never invent a value to fill a field. If a required field is genuinely undecidable from the input, put the question in clarify_questions instead of guessing. The schema and rules in your task are the contract: follow them as written, and return only that JSON object.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
