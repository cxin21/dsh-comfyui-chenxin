import { describe, expect, it } from 'vitest';
import type { PackDeps } from '../../src/kernel/pack/types.js';
import h3Pack from '../../src/packs/h3/pack.js';
import { D_SCRIPT_IR, dBeat, dShot } from '../plugin/helpers.js';

const threeBeats = [
  dBeat('B01', [dShot('B01-S1', 4)]),
  dBeat('B02', [dShot('B02-S1', 4)]),
  dBeat('B03', [dShot('B03-S1', 4)]),
];

function deps(): PackDeps {
  return {
    runAgent: async (roleId) => {
      if (roleId === 'script-analyst') return JSON.stringify(D_SCRIPT_IR);
      if (roleId === 'beat-director') return JSON.stringify({ beats: threeBeats });
      if (roleId === 'writer') return JSON.stringify({ shots: [{ what: 'Fight CG clash in neon streets', who: 'S1', duration_seconds: 4, camera: 'slow push in', action: 'The fighters cross the street.', micro: 'Neon reflects in the rain.', carry: 'They face each other.', ambient: 'city hum', dialogue: null }] });
      if (roleId === 'continuity-auditor') return JSON.stringify({ verdict: 'pass', findings: [] });
      if (roleId === 'repairer') return JSON.stringify({});
      throw new Error(`unexpected H3 role: ${roleId}`);
    },
  };
}

describe('H3 directing duration regression', () => {
  it('keeps three valid 4-second beats non-critical for a Chinese script request', async () => {
    const outcome = await h3Pack.run({ script: '3个分镜每个5秒的打斗CG动画' }, deps());
    const storyboard = outcome.result as { beats: Array<{ shots: Array<{ prompt?: { text: string } }> }> };

    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBe('completed');
    expect(outcome.gates.every((gate) => gate.severity !== 'critical')).toBe(true);
    expect(outcome.gates.some((gate) => gate.rule === 'G-duration')).toBe(false);
    expect(storyboard.beats).toHaveLength(3);
    expect(storyboard.beats.flatMap((beat) => beat.shots).every((shot) => Boolean(shot.prompt?.text))).toBe(true);
  });
});
