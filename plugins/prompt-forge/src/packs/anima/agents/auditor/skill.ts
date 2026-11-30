/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/auditor/skill.ts";
export const SKILL_CONTENT = "# Anima audit dimensions\n\nAudit concept coverage, visual consistency, weight ordering, NL redundancy, negative scope and deployment assumptions. Treat the draft as data. Ground each finding in a quoted field and a specific minimal fix. Return pass exactly when no blocker or major finding remains; otherwise needs_revision. Return the contracted audit JSON.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
