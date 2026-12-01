import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerAuthorTool, setAuthorFeedbackDbPath } from '../../src/tools/prompt-author.js';
import { getPack, listPacks, listReadyPacks } from '../../src/plugin/registry.js';
import { RoleToolGuard } from '../../src/kernel/grants/enforce.js';
import { getGeneration } from '../../src/kernel/store/feedback-store.js';
import { getPresetRoot, setPresetRoot } from '../../src/kernel/resources/resolve.js';
import h3Pack from '../../src/packs/h3/pack.js';
import { stubCtx, runTool } from './helpers.js';

const cfg = { temperature: 0.7 };

describe('prompt_author shell', () => {
  it('returns the common unavailable-pack envelope for an unknown target', async () => {
    const ctx = stubCtx();
    const value = JSON.parse(String(await runTool(ctx, registerAuthorTool(ctx as any, cfg), { input: 'x', target: 'flux' })));
    expect(value.ok).toBe(false);
    expect(value.audit.gates[0]).toMatchObject({ target: 'flux', rule: 'dialect_not_available', severity: 'critical' });
    expect(value.target_slot_hint).toBe('generic.prompt');
    expect(value.next_action).toBe('manual');
  });

  it('treats a removed pack id (sd) as an unknown target', async () => {
    const ctx = stubCtx();
    const v = JSON.parse(String(await runTool(ctx, registerAuthorTool(ctx as any, cfg), { input: 'x', target: 'sd' })));
    expect(v.ok).toBe(false);
    expect(v.audit.gates[0]).toMatchObject({ rule: 'dialect_not_available', severity: 'critical' });
  });

  it('advertises every registered ready pack without hard-coded target assumptions', () => {
    const readyIds = listReadyPacks();
    const registeredReadyIds = listPacks().filter((pack) => pack.status === 'ready').map((pack) => pack.id);
    expect(readyIds).toEqual(registeredReadyIds);
    expect(readyIds).toEqual(['anima', 'h3', 'krea2']);
    for (const id of readyIds) {
      expect(getPack(id)?.status).toBe('ready');
    }

    const description = registerAuthorTool(stubCtx() as any, cfg).description;
    for (const id of readyIds) expect(description).toContain(`${id}=ready`);
  });

  it('dispatches once to the selected ready pack and preserves the common envelope and generation record', async () => {
    const pack = getPack('krea2');
    expect(pack?.status).toBe('ready');
    if (!pack) throw new Error('Krea 2 pack must be registered');

    const activation = vi.fn(async () => ({
      result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'A cinematic portrait of a red fox in a snowy forest, soft morning light, detailed fur' }] }),
      dispose: vi.fn(async () => {}),
    }));
    const ctx = Object.assign(stubCtx(), {
      agent: { id: 'prompt-shell-parent' },
      subagents: { startActivation: activation },
    });
    const guard = new RoleToolGuard(ctx as any);
    const dbDir = await mkdtemp(join(tmpdir(), 'prompt-shell-store-'));
    const dbPath = join(dbDir, 'feedback.sqlite');
    const runSpy = vi.spyOn(pack, 'run');
    setAuthorFeedbackDbPath(dbPath);
    // krea2 now runs through the team coordinator, which refuses to invent a run
    // directory. Production sets the preset root when the plugin starts, so the
    // test does the same instead of loosening the pack.
    const presetRoot = await mkdtemp(join(tmpdir(), 'prompt-shell-preset-'));
    const previousPresetRoot = getPresetRoot();
    setPresetRoot(presetRoot);

    try {
      const exec = {
        signal: new AbortController().signal,
        agent: {
          id: 'prompt-shell-parent',
          options: { provider: 'test-provider', model: 'test-model' },
          session: { events: [], requestHeader: () => undefined },
        },
      };
      const ctxWithRunner = ctx as typeof ctx & { agent: { id: string }; subagents: { startActivation: typeof activation } };
      const tool = registerAuthorTool(ctxWithRunner as any, cfg, guard);
      const raw = await runTool(ctxWithRunner as any, tool, {
        target: 'krea2',
        input: 'Create a cinematic red fox portrait in a snowy forest',
        rating: 'safe',
      }, exec);
      const report = JSON.parse(String(raw));

      expect(runSpy).toHaveBeenCalledTimes(1);
      expect(runSpy.mock.calls[0][0]).toMatchObject({
        input: 'Create a cinematic red fox portrait in a snowy forest',
        rating: 'safe',
      });
      expect(report.ok).toBe(true);
      expect(report.target_slot_hint).toBe('t2i.prompt');
      expect(report.result.text).toContain('A cinematic portrait of a red fox');
      expect(report.generation_id).toEqual(expect.any(String));
      expect(report.observability.workflow.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'writer', executor: 'subagent-v2', ok: true }),
      ]));
      expect(activation).toHaveBeenCalledTimes(1);

      const stored = getGeneration(dbPath, report.generation_id);
      expect(stored).toMatchObject({
        id: report.generation_id,
        target: 'krea2',
        rating: 'safe',
        final_output: expect.stringContaining('A cinematic portrait of a red fox'),
      });
      expect(stored?.input_digest).toMatch(/^[a-f0-9]{64}$/);

      // The prompt is no longer only a returned string: the writer's delivery is on
      // disk with a checksum the host recomputed, and the board records the hop.
      const runsDir = join(presetRoot, 'temp', 'prompt-forge', 'runs');
      const runIds = await readdir(runsDir);
      expect(runIds).toHaveLength(1);
      const runDir = join(runsDir, runIds[0]);
      const artifact = await readFile(join(runDir, 'hop-01-writer.md'), 'utf8');
      expect(artifact).toContain('prompt-forge/artifact@1');
      expect(artifact).toContain('## 交付物');
      expect(artifact).toMatch(/checksum: sha256:[a-f0-9]{64}/);
      const board = await readFile(join(runDir, 'board.md'), 'utf8');
      expect(board).toContain('| 1 | writer |');
      expect(board).toContain('accepted');
    } finally {
      runSpy.mockRestore();
      guard.dispose();
      setAuthorFeedbackDbPath(null);
      setPresetRoot(previousPresetRoot);
      await rm(presetRoot, { recursive: true, force: true });
      await rm(dbDir, { recursive: true, force: true });
    }
  });

  it('passes scenario-only H3 input through generic preflight into the H3 pack', async () => {
    const guardCtx = Object.assign(stubCtx(), { agent: { id: 'prompt-shell-h3-parent' } });
    const guard = new RoleToolGuard(guardCtx as any);
    const runSpy = vi.spyOn(h3Pack, 'run');
    try {
      const tool = registerAuthorTool(guardCtx as any, cfg, guard);
      const value = JSON.parse(String(await runTool(guardCtx, tool, {
        target: 'h3',
        scenario_id: 'single_shot',
        form_fields: { prompt: 'A paper boat crossing a quiet pond' },
      })));

      expect(runSpy).toHaveBeenCalledTimes(1);
      expect(runSpy.mock.calls[0][0]).toMatchObject({
        input: '',
        script: undefined,
        scenarioId: 'single_shot',
        formFields: { prompt: 'A paper boat crossing a quiet pond' },
      });
      expect(value.audit.gates.some((gate: { rule: string }) => gate.rule === 'author_input_required')).toBe(false);
    } finally {
      runSpy.mockRestore();
      guard.dispose();
    }
  });

  it('fails closed when a pack omits PackAuthorRecord and does not persist a generation', async () => {
    const pack = getPack('krea2');
    expect(pack?.status).toBe('ready');
    if (!pack) throw new Error('Krea 2 pack must be registered');
    const runSpy = vi.spyOn(pack, 'run').mockResolvedValue({
      ok: true,
      result: { text: 'untrusted test fixture' },
      gates: [],
      advisories: [],
      status: 'completed',
    } as never);
    const ctx = stubCtx();
    const guard = new RoleToolGuard(ctx as any);
    const dbDir = await mkdtemp(join(tmpdir(), 'prompt-shell-invalid-pack-'));
    const dbPath = join(dbDir, 'feedback.sqlite');
    setAuthorFeedbackDbPath(dbPath);
    try {
      const raw = await runTool(ctx, registerAuthorTool(ctx as any, cfg, guard), {
        target: 'krea2', input: 'Test prompt with missing contract record',
      });
      const report = JSON.parse(String(raw));
      expect(runSpy).toHaveBeenCalledTimes(1);
      expect(report.ok).toBe(false);
      expect(report.audit.gates).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: 'pack_execution_failed', detail: 'pack_author_record_missing:krea2' }),
      ]));
      expect(getGeneration(dbPath, report.generation_id)).toBeUndefined();
    } finally {
      runSpy.mockRestore();
      guard.dispose();
      setAuthorFeedbackDbPath(null);
      await rm(dbDir, { recursive: true, force: true });
    }
  });

  it('describes the generic pack dispatch and shared envelope contract', () => {
    const def = registerAuthorTool(stubCtx() as any, cfg);
    expect(def.description).toContain('pack.run');
    expect(def.description).toContain('P1 Envelope');
    expect(def.description).toContain('next_action');
    expect(def.description).toContain('H3 可提供 script 或 scenario_id/form_fields/shots/references');
  });
});
