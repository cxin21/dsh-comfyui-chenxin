/** Role-local skill-B, compiled into dist (§14.3). */
import { registerPackSkill } from '../../../../kernel/pack/skill-registry.js';

export const SKILL_REF = "agents/writer/skill.ts";
export const SKILL_CONTENT = "# Anima tag order\n\nTranslate every blueprint concept into a verified tag or an incremental English NL sentence. Use catalog_search only for fallback checks, at most five calls. Keep user-named verbatim text intact. Order tag groups as quality/meta/year/safety, count, character, series, artist, general tags. Choose one framing; describe only visible body regions. Let the compiler enforce counts, ordering and weights. Return the contracted writer JSON.";
registerPackSkill("anima", SKILL_REF, SKILL_CONTENT);
