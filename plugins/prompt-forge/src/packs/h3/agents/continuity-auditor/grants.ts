import type { GrantDeclaration } from '../../../../kernel/grants/types.js';
import { SKILL_REF } from './skill.js';

/** Short high-frequency instructions use always; no fake lazy-expansion protocol. */
export const ROLE_GRANTS: GrantDeclaration = {
  skills: [{ kind: 'pack-skill', ref: SKILL_REF, scope: 'role', declaredBy: 'h3/continuity-auditor', inject: 'always', reason: "Continuity check dimensions role-local instructions" }],
};
