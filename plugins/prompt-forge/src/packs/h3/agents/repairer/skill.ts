/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/repairer/skill.ts";
export const SKILL_CONTENT = "# Repair routing and facets\n\nChoose the smallest sufficient repair: edit, single-shot replacement, section redo, then scene redesign. Keep id, stage, reference_plan, continuity_handoff, direction and shot_intent unchanged. Propose reference changes separately for the orchestrator to decide. Apply only cited findings and return the contracted ShotPatch JSON.";
registerPackSkill("h3", SKILL_REF, SKILL_CONTENT);
