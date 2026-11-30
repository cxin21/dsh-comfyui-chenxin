import type { GrantDeclaration } from '../../../../kernel/grants/types.js';
import { SKILL_REF } from './skill.js';

/** Short high-frequency instructions use always; no fake lazy-expansion protocol. */
export const ROLE_GRANTS: GrantDeclaration = {
  tools: [{ tool: 'catalog_search', scope: 'pack', declaredBy: 'anima', onlyRoles: ['writer', 'auditor', 'repairer'], reason: 'Anima tag evidence fallback for writing, audit and repair' }],
  skills: [{ kind: 'pack-skill', ref: SKILL_REF, scope: 'role', declaredBy: 'anima/auditor', inject: 'always', reason: "Anima audit dimensions role-local instructions" }],
};
