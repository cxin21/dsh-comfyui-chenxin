import type { GrantDeclaration } from '../../../../kernel/grants/types.js';
import { SKILL_REF } from './skill.js';

/** Short high-frequency instructions use always; no fake lazy-expansion protocol. */
export const ROLE_GRANTS: GrantDeclaration = {
  skills: [{ kind: 'pack-skill', ref: SKILL_REF, scope: 'role', declaredBy: 'h3/beat-director', inject: 'always', reason: "Beat planning and rhythm role-local instructions" }],
};
