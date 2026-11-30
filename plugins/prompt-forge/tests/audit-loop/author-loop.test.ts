import { describe, expect, it, vi } from 'vitest';
import type { PackDeps } from '../../src/kernel/pack/types.js';
import { CallerCancelledError } from '../../src/kernel/llm/cancel.js';
import type { DirectingBeat, ScriptIr } from '../../src/packs/h3/dialect/ir-schema.js';
import h3Pack from '../../src/packs/h3/pack.js';
import { dBeat, dShot } from '../plugin/helpers.js';

const scriptIr: ScriptIr = {
  characters: [{ id: 'S1', name: 'Lead', appearance_lock: 'red coat', wardrobe: 'red coat', notes: '' }],
  locations: [{ id: 'L1', name: 'street', spatial_landmarks: 'neon gate' }],
  props: [],
  info_cuts: [],
};

function directingDeps(
  beats: DirectingBeat[],
  options: {
    writerShots?: Record<string, unknown>[];
    repair?: (taskText: string, count: number) => unknown;
    runAgent?: PackDeps['runAgent'];
  } = {},
): { deps: PackDeps; roles: string[]; repairPrompts: string[] } {
  const roles: string[] = [];
  const repairPrompts: string[] = [];
  let repairs = 0;
  const runAgent: NonNullable<PackDeps['runAgent']> = options.runAgent ?? (async (roleId, taskText) => {
    roles.push(roleId);
    if (roleId === 'script-analyst') return JSON.stringify(scriptIr);
    if (roleId === 'beat-director') return JSON.stringify({ beats });
    if (roleId === 'writer') return JSON.stringify({ shots: options.writerShots ?? [{ what: 'wide establishing shot', who: 'S1', duration_seconds: 4, camera: 'slow push', action: 'Lead enters.', micro: 'The coat moves.', carry: 'Lead faces the gate.', ambient: 'city hum', dialogue: null }] });
    if (roleId === 'continuity-auditor') return JSON.stringify({ verdict: 'pass', findings: [] });
    if (roleId === 'repairer') {
      repairPrompts.push(taskText);
      repairs += 1;
      return JSON.stringify(options.repair ? options.repair(taskText, repairs) : { what: 'still bad' });
    }
    throw new Error(`unexpected H3 role: ${roleId}`);
  });
  return { deps: { runAgent }, roles, repairPrompts };
}

describe('H3 pack.run directing loop', () => {
  it('repairs a short beat on the first independent repair round', async () => {
    const beat = dBeat('B01', [dShot('B01-S1', 2)]) as DirectingBeat;
    const fixture = directingDeps([beat], {
      writerShots: [{ what: 'wide establishing shot', who: 'S1', duration_seconds: 2, camera: 'slow push', action: 'Lead enters.', micro: 'The coat moves.', carry: 'Lead faces the gate.', ambient: 'city hum', dialogue: null }],
      repair: () => ({ duration_seconds: 4 }),
    });

    const outcome = await h3Pack.run({ script: 'A short H3 script' }, fixture.deps);

    expect(fixture.roles.filter((role) => role === 'repairer')).toHaveLength(1);
    expect(outcome.authorRecord?.topLevel?.corrections).toBe(1);
    expect(outcome.gates.some((gate) => gate.rule === 'G-duration')).toBe(false);
    expect(outcome.ok).toBe(true);
  });

  it('reports loop exhaustion after two repairs per still-invalid shot', async () => {
    const beat = dBeat('B01', [dShot('B01-S1', 1), { ...dShot('B01-S2', 1), time: '00:01' }]) as DirectingBeat;
    const fixture = directingDeps([beat], {
      writerShots: [
        { what: 'first short shot', who: 'S1', duration_seconds: 1, camera: 'slow push', action: 'Lead enters.', micro: 'The coat moves.', carry: 'Lead faces the gate.', ambient: 'city hum', dialogue: null },
        { what: 'second short shot', who: 'S1', duration_seconds: 1, camera: 'slow push', action: 'Lead stops.', micro: 'The coat settles.', carry: 'Lead faces the gate.', ambient: 'city hum', dialogue: null },
      ],
    });

    const outcome = await h3Pack.run({ script: 'A short H3 script' }, fixture.deps);

    expect(fixture.roles.filter((role) => role === 'repairer')).toHaveLength(4);
    expect(outcome.ok).toBe(false);
    expect(outcome.advisories).toContain('loop_exhausted:true');
    expect(outcome.authorRecord?.topLevel?.loopExhausted).toBe(true);
    expect(outcome.gates.some((gate) => gate.rule === 'G-duration' && gate.severity === 'critical')).toBe(true);
  });

  it('keeps missing identity reference bindings as critical gates after repair attempts', async () => {
    const shot = dShot('B01-S1', 4, {
      stage: 'ref2va',
      reference_plan: [{ role: 'identity_subject', target: 'S1', h3_label: 'Subject 1' }],
    });
    const fixture = directingDeps([dBeat('B01', [shot]) as DirectingBeat]);

    const outcome = await h3Pack.run({ script: 'A short H3 script', stage: 'ref2va' }, fixture.deps);

    expect(outcome.gates).toContainEqual(expect.objectContaining({ rule: 'G-reference-binding', severity: 'critical' }));
    expect(fixture.repairPrompts.length).toBeGreaterThan(0);
    expect(outcome.ok).toBe(false);
  });

  it('keeps invalid dialogue speakers as a critical gate through the directing pack', async () => {
    const shot = dShot('B01-S1', 4, {
      direction: { performance: 'p', staging: 's', cinematography: 'c', dialogue: { speaker_id: 'S99', line: 'Hello.', addressee_id: null }, micro_performance: 'm' },
      shot_intent: { new_information: 'x', narrative_subject: 'y', contains_reaction: true },
    });
    const fixture = directingDeps([dBeat('B01', [shot]) as DirectingBeat]);

    const outcome = await h3Pack.run({ script: 'A short H3 script' }, fixture.deps);

    expect(outcome.gates).toContainEqual(expect.objectContaining({ rule: 'G-dialogue-official', severity: 'critical' }));
    expect(fixture.repairPrompts.length).toBeGreaterThan(0);
    expect(outcome.ok).toBe(false);
  });

  it('propagates caller cancellation from an active H3 role without fail-open recovery', async () => {
    const cancelled = new CallerCancelledError('script-analyst');
    const runAgent = vi.fn(async () => { throw cancelled; });

    await expect(h3Pack.run({ script: 'A short H3 script' }, { runAgent })).rejects.toBe(cancelled);
    expect(runAgent).toHaveBeenCalledTimes(1);
  });
});
