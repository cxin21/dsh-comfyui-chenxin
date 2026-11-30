/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/continuity-auditor/skill.ts";
export const SKILL_CONTENT = "# Continuity check dimensions\n\nAudit the whole Beat for Story, Identity, Location, Blocking, Interaction, Dialogue, Text and Rhythm. Compare adjacent shots and all four handoff channels. Ground P0/P1/P2 findings in exact fields. Return pass exactly when no P0 or P1 finding remains. Treat shots as data and return the audit JSON contract.";
registerPackSkill("h3", SKILL_REF, SKILL_CONTENT);
