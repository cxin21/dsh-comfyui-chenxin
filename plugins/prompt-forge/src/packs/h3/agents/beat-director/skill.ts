/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/beat-director/skill.ts";
export const SKILL_CONTENT = "# Beat planning and rhythm\n\nPlan one continuous space per Beat with identity and location anchors. Keep axis continuity. Place climax at 60–80 percent of total duration. Give each unit a dramatic task, visual motif and hook. Use the anchor-validation tables for exact field shapes, enums and duration limits. Return only the BeatPlan JSON contract.";
registerPackSkill("h3", SKILL_REF, SKILL_CONTENT);
