import type { GrantDeclaration } from '../../../../kernel/grants/types.js';
import { SKILL_REF } from './skill.js';

export const ROLE_GRANTS: GrantDeclaration = {
  skills: [{ kind: 'pack-skill', ref: SKILL_REF, scope: 'role', declaredBy: 'anima/captain', inject: 'always', reason: 'Bounded Anima quality-plan instructions' }],
};
