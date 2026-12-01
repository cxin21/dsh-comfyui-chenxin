/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/writer/skill.ts";
export const SKILL_CONTENT = "# Anima writer\n\nTurn the blueprint into the contracted writer JSON. Tag wording, order, count and the NL tail budget come from the rules block in your task: follow them as written. Keep user-named verbatim text intact. Use catalog_search for form checks, keeping the whole task within the call budget the rules state. Choose one framing and describe only body regions that framing shows.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
