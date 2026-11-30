/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/script-analyst/skill.ts";
export const SKILL_CONTENT = "# Script IR tables\n\nExtract characters, locations, props and information cuts from the source script. Preserve dialogue character-for-character in its source language. Record each speaker and location anchor explicitly. Use the requested ScriptIR schema and return only its JSON object.";
registerPackSkill("h3", SKILL_REF, SKILL_CONTENT);
