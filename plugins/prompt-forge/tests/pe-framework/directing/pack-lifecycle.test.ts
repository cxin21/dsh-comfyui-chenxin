import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PackDeps, PackInput } from '../../../src/kernel/pack/types.js';
import type { DirectingIr, ScriptIr } from '../../../src/packs/h3/dialect/ir-schema.js';
import h3Pack from '../../../src/packs/h3/pack.js';

const scriptIr: ScriptIr = {
  characters: [{ id: 'S1', name: 'Lead', appearance_lock: 'red coat', wardrobe: 'red coat', notes: '' }],
  locations: [{ id: 'L1', name: 'street', spatial_landmarks: 'neon gate' }],
  props: [],
  info_cuts: [{ beat_hint: 'B01', change: 'lead enters' }],
};
const beatDirector = JSON.stringify({ beats: [{
  id: 'B01', purpose: 'establish',
  creative_intent: { state_before: 'quiet', trigger: 'lead enters', state_after: 'alert', audience_takeaway: 'lead is decisive' },
  location_id: 'L1', character_ids: ['S1'],
  shots: [{
    id: 'B01-S1', purpose_tag: 'establish', time: '00:00-00:04', duration_seconds: 4,
    who: 'S1', shot_size: '全景', camera: '广角·慢推', transition: '硬切', technique: null,
    action: 'Lead enters the street.', micro: 'The coat moves in the wind.', carry: 'Lead faces the gate.',
    ambient: 'city hum', music: '', what: 'A wide view of a quiet neon street.', sound: 'city hum', stage: 't2va', route_reason: 'No external references.',
    shot_intent: { new_information: 'lead enters', narrative_subject: 'lead', contains_reaction: false }, reference_plan: [],
    direction: { performance: 'walks steadily', staging: 'center frame', cinematography: 'slow push', dialogue: null, micro_performance: 'steady breath' },
    continuity_handoff: { positions: 'center frame', emotion: 'calm', props: 'none', audio: 'city hum' },
  }],
}] });
const shotWriter = JSON.stringify({ shots: [{
  what: 'A wide view of the neon street.', who: 'S1', duration_seconds: 4, camera: 'slow push in',
  action: 'Lead enters the street.', micro: 'The coat moves in the wind.', carry: 'Lead faces the gate.',
  ambient: 'city hum', dialogue: null,
}] });
const auditor = JSON.stringify({ verdict: 'pass', findings: [] });

function responseForRole(roleId: string): string {
  switch (roleId) {
    case 'script-analyst': return JSON.stringify(scriptIr);
    case 'beat-director': return beatDirector;
    case 'writer': return shotWriter;
    case 'continuity-auditor': return auditor;
    case 'repairer': return shotWriter;
    default: throw new Error(`unexpected H3 role: ${roleId}`);
  }
}

function directingDeps(overrides: Partial<PackDeps> = {}): PackDeps {
  return {
    runAgent: async (roleId) => responseForRole(roleId),
    ...overrides,
  };
}

describe('H3 pack lifecycle routing and artifact projection', () => {
  it('routes scenario/shots-only input through the H3 dialect and preserves caller references', async () => {
    const reference = { who: 'S1', image: 'real/caller-reference.png', width: 640, height: 480 };
    let seen: { target: string; scenarioId?: string; stage?: string; judge?: string; refs?: unknown[]; dialectId: string } | undefined;
    const deps: PackDeps = {
      author: {
        runStage: async (pipelineInput, dialect) => {
          seen = {
            target: pipelineInput.target,
            scenarioId: pipelineInput.scenarioId,
            stage: pipelineInput.stage,
            judge: pipelineInput.judge,
            refs: pipelineInput.formFields?.references as unknown[] | undefined,
            dialectId: dialect.id,
          };
          return {
            ok: true,
            result: { text: 'compiled H3 text', text_zh: 'H3 文本' },
            gates: [],
            advisories: [],
            assumptions: [],
            targetSlotHint: 't2v.prompt',
            trace: { stages: [] },
          };
        },
      },
    };
    const input: PackInput = {
      input: 'Subject text supplied by the shared preflight',
      scenarioId: 'full_reference',
      stage: 'ref2va',
      judgeMode: 'fast',
      formFields: { subject: 'Lead in neon street' },
      references: [reference],
    };

    const result = await h3Pack.run(input, deps);

    expect(seen).toEqual({ target: 'h3', scenarioId: 'full_reference', stage: 'ref2va', judge: 'fast', refs: [reference], dialectId: 'h3' });
    expect(result.ok).toBe(true);
    expect(result.authorRecord?.stage.result).toEqual({ text: 'compiled H3 text', text_zh: 'H3 文本' });
  });

  it('passes an explicit T2VA stage to the directing lifecycle and clears invented reference plans', async () => {
    const modelPlan = JSON.parse(beatDirector) as { beats: Array<{ shots: Array<Record<string, unknown>> }> }
    modelPlan.beats[0]!.shots[0]!.stage = 'ref2va'
    modelPlan.beats[0]!.shots[0]!.reference_plan = [
      { role: 'identity_subject', target: 'S1', h3_label: 'Subject 1' },
    ]
    const result = await h3Pack.run({ input: 'A short script', script: 'A short script', stage: 't2va' }, directingDeps({
      runAgent: async (roleId) => roleId === 'beat-director' ? JSON.stringify(modelPlan) : responseForRole(roleId),
    }))

    const stage = result.authorRecord?.stage
    const storyboard = (stage?.result as { storyboard?: DirectingIr } | undefined)?.storyboard
    expect(storyboard?.beats[0]?.shots[0]?.stage).toBe('t2va')
    expect(storyboard?.beats[0]?.shots[0]?.reference_plan).toEqual([])
    expect(stage?.gates.some((gate) => gate.rule === 'G-reference-binding')).toBe(false)
    expect(stage?.advisories).toContain('s2_reference_plan_cleared_for_t2va:1')
  })

  it('honors judge_mode off by skipping only the LLM auditor and preserving machine gates', async () => {
    const modelPlan = JSON.parse(beatDirector) as { beats: Array<{ shots: Array<Record<string, unknown>> }> }
    modelPlan.beats[0]!.shots[0]!.purpose_tag = 'mixed'
    const roles: string[] = []

    const result = await h3Pack.run({ input: 'A short script', script: 'A short script', stage: 't2va', judgeMode: 'off' }, directingDeps({
      runAgent: async (roleId) => {
        roles.push(roleId)
        return roleId === 'beat-director' ? JSON.stringify(modelPlan) : responseForRole(roleId)
      },
    }))

    expect(roles).not.toContain('continuity-auditor')
    expect(result.gates.some((gate) => gate.rule === 'G-schema')).toBe(true)
  })

  it('keeps the continuity LLM auditor enabled for fast mode', async () => {
    const roles: string[] = []
    const result = await h3Pack.run({ input: 'A short script', script: 'A short script', stage: 't2va', judgeMode: 'fast' }, directingDeps({
      runAgent: async (roleId) => {
        roles.push(roleId)
        return responseForRole(roleId)
      },
    }))

    expect(roles).toContain('continuity-auditor')
    expect(result.ok).toBe(true)
  })

  it('records every role hop on disk when the host provides a run directory', async () => {
    const runDir = await mkdtemp(join(tmpdir(), 'h3-runs-'));
    try {
      const result = await h3Pack.run({ input: 'A short script', script: 'A short script', stage: 't2va', judgeMode: 'fast' }, directingDeps({ runDir }));

      expect(result.status).toBe('completed');
      const analyst = await readFile(join(runDir, 'hop-01-script-analyst.md'), 'utf8');
      expect(analyst).toContain('role: script-analyst');
      const director = await readFile(join(runDir, 'hop-02-beat-director.md'), 'utf8');
      expect(director).toContain('role: beat-director');
      const writer = await readFile(join(runDir, 'hop-03-writer.md'), 'utf8');
      expect(writer).toContain('role: writer');
      expect(writer).toContain('## 交付物');
      expect(writer).toMatch(/checksum: sha256:[a-f0-9]{64}/);
      const auditor = await readFile(join(runDir, 'hop-04-continuity-auditor.md'), 'utf8');
      expect(auditor).toContain('role: continuity-auditor');
      const board = await readFile(join(runDir, 'board.md'), 'utf8');
      expect(board).toContain('| 1 | script-analyst |');
      expect(board).toContain('| 2 | beat-director |');
      expect(board).toContain('| 3 | writer |');
      expect(board).toContain('| 4 | continuity-auditor |');
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });

  it('resolves script file paths inside the H3 pack before directing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'h3-script-'));
    const file = join(dir, 'story.md');
    const scriptText = 'The protagonist turns toward the lighthouse.';
    await writeFile(file, scriptText, 'utf8');
    let analystTask = '';
    try {
      const result = await h3Pack.run({ script: file }, directingDeps({
        runAgent: async (roleId, taskText) => {
          if (roleId === 'script-analyst') {
            analystTask = taskText;
            return JSON.stringify(scriptIr);
          }
          return responseForRole(roleId);
        },
      }));
      expect(result.status).toBe('completed');
      expect(analystTask).toContain(scriptText);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('writes exact H3 engineering files at approval and completion, and reports missing receipts', async () => {
    const requests: Array<{ directory?: string; files: Readonly<Record<string, string | Uint8Array>> }> = [];
    let writeNo = 0;
    const writeArtifacts = vi.fn(async (request: { directory?: string; files: Readonly<Record<string, string | Uint8Array>> }) => {
      requests.push(request);
      writeNo += 1;
      if (writeNo === 1) return undefined;
      return { directory: 'resolved/project', paths: Object.keys(request.files) };
    });
    const deps = directingDeps({ author: { writeArtifacts } });

    const approval = await h3Pack.run({ script: 'A short H3 script', project: 'project', awaitUserApproval: true }, deps);
    const completed = await h3Pack.run({ script: 'A short H3 script', project: 'project' }, deps);

    expect(approval.status).toBe('awaiting_approval');
    expect(approval.advisories).toContain('engineering_emit_unavailable: artifact writer returned no receipt');
    expect(completed.status).toBe('completed');
    expect(completed.authorRecord?.topLevel).toMatchObject({ engineeringArtifacts: { directory: 'resolved/project' } });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.directory).toBe('project');
    expect(Object.keys(requests[0]?.files ?? {})).toEqual(['storyboard.json', 'continuity-ledger.json']);
    expect(Object.keys(requests[1]?.files ?? {})).toEqual(['storyboard.json', 'continuity-ledger.json', 'prompts/B01-S1.txt']);
    expect(requests[1]?.files['prompts/B01-S1.txt']).toContain('wide view');
    expect(writeArtifacts).toHaveBeenCalledTimes(2);
  });


  it('projects resume script mismatch as critical without rerunning S1/S2', async () => {
    const pending = await h3Pack.run({ script: 'Original script', awaitUserApproval: true }, directingDeps());
    const storyboard = pending.result as DirectingIr;
    const runAgent = vi.fn(async (roleId: string) => {
      if (roleId === 'script-analyst') throw new Error('S1 must not run');
      if (roleId === 'beat-director') throw new Error('S2 must not run');
      return responseForRole(roleId);
    });
    const changedDeps = directingDeps({ runAgent });

    const result = await h3Pack.run({ script: 'Changed script', resumeStoryboard: storyboard }, changedDeps);

    expect(result.ok).toBe(false);
    expect(result.gates).toContainEqual(expect.objectContaining({ rule: 'resume_script_mismatch', severity: 'critical' }));
    expect(result.authorRecord?.stage).toBeDefined();
    expect(runAgent).not.toHaveBeenCalled();
  });
});
