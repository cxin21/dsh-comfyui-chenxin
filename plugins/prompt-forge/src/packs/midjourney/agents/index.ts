import type { AgentTeam } from '../../../kernel/pack/types.js';
import { midjourneyWriter } from './writer.js';

export const midjourneyTeam: AgentTeam = {
  roles: { writer: midjourneyWriter },
};
