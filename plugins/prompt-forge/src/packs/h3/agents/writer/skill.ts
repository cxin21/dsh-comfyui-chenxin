/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/writer/skill.ts";
export const SKILL_CONTENT = "# H3 prompt writing\n\nWrite exactly the current shot from its skeleton. Use natural English camera-action sentences with amplitude and speed; later cuts use increasing At MM:SS.mmm timestamps. Preserve dialogue verbatim in its language tags. Separate dialogue, ambience and non-diegetic music. Carry identity/location references and handoff fields unchanged. Return the requested JSON object.";
registerPackSkill("h3", SKILL_REF, SKILL_CONTENT);
