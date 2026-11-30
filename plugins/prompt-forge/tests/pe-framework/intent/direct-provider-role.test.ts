import { describe, expect, it } from 'vitest';
import { createDirectIntentProvider } from '../../../src/kernel/llm/direct-provider.js';
import '../../../src/packs/anima/agents/author/spec.js';
import { ANIMA_SEMANTIC_PERSONA, ANIMA_SEMANTIC_SCHEMA } from '../../../src/packs/anima/agents/author/personas.js';

const semanticDraft = JSON.stringify({
  schema_version: 1,
  media: 'image',
  core: {
    concept: 'an adult botanist in a forest',
    scene: { environment: 'forest', time_of_day: 'night', weather: 'mist', lighting_idea: 'lantern light' },
    style_hints: [],
  },
  subjects: [{ id: 'S1', count: 1, identity: 'adult botanist', appearance: 'field clothes', pose: 'kneeling', expression: 'focused' }],
  composition: { framing: 'waist-up', camera_angle: 'three-quarter view', placement: 'center' },
  mood: 'quiet',
  negative_hints: [],
});

describe('direct intent role routing', () => {
  it('uses the selected Anima IntentSpec execution role for blueprint/compositing mode', async () => {
    const roles: string[] = [];
    const provider = createDirectIntentProvider({} as never, {
      runRole: async (roleId) => {
        roles.push(roleId);
        return semanticDraft;
      },
    });

    const draft = await provider({
      target: 'anima',
      input: 'An adult botanist examines a plant in a forest at night.',
      round: 0,
      blueprintMode: true,
      blueprintExpectedMedia: 'image',
      compositingMode: true,
      persona: ANIMA_SEMANTIC_PERSONA,
      schema: ANIMA_SEMANTIC_SCHEMA,
    }, {
      agent: { options: { provider: 'test', model: 'test-model' } },
      signal: new AbortController().signal,
    });

    expect(roles).toEqual(['author']);
    expect(draft.semantic).toBeDefined();
  });
});
