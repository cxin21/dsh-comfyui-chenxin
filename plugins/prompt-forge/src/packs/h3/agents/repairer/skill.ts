/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/repairer/skill.ts";
export const SKILL_CONTENT = "# Repair routing and facets\n\nChoose the smallest sufficient repair: edit, single-shot replacement, section redo, then scene redesign. Keep id, stage, reference_plan, direction and shot_intent unchanged. continuity_handoff is normally off-limits too, EXCEPT when a G-handoff/G-schema finding cites it — then filling or moving it down to the cited shot(s) is the required repair. Propose reference changes separately for the orchestrator to decide. Apply only cited findings and return the contracted ShotPatch JSON.";
registerPackSkill("h3", SKILL_REF, SKILL_CONTENT);
