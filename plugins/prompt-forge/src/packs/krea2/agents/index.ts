import type { AgentTeam } from '../../../kernel/pack/types.js';
import { kreaWriter } from './writer.js';

export const kreaTeam: AgentTeam = {
  roles: { writer: kreaWriter },
};
