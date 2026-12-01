import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { auditKrea } from './audit/index.js';
import { compileKrea, validateKreaOptions } from './dialect/index.js';
import { krea2Pack } from './pack.js';

describe('krea2 · compile', () => {
  it('collapses whitespace and keeps every control out of the prompt body', () => {
    const compiled = compileKrea({
      prompt: '  a   lone   lighthouse  \n on a basalt coast ',
      options: { aspectRatio: '16:9', resolution: '2k', variant: 'large', mode: 't2i', styleStrength: 0.4, seed: 12 },
    });
    expect(compiled.text).toBe('a lone lighthouse on a basalt coast');
    expect(compiled.options.aspectRatio).toBe('16:9');
    expect(compiled.options.seed).toBe(12);
  });

  it('appends exclusions as a plain trailing clause rather than negative syntax', () => {
    const compiled = compileKrea({ prompt: 'a paper crane', options: { exclusions: ['text', 'watermark', 'Text'] } });
    expect(compiled.text).toBe('a paper crane Avoid: text, watermark.');
    expect(compiled.exclusions).toEqual(['text', 'watermark']);
    expect(auditKrea(compiled).some((gate) => gate.rule === 'negative_exclusions_unverified')).toBe(true);
  });
});

describe('krea2 · validate', () => {
  it('rejects unknown options and out-of-range aspect ratios', () => {
    expect(validateKreaOptions({ version: 'v7' }).error).toContain('unsupported Krea 2 option');
    expect(validateKreaOptions({ aspectRatio: '5:4' }).error).toContain('aspectRatio must be one of');
    expect(validateKreaOptions({ styleStrength: 2 }).error).toContain('styleStrength');
  });

  it('requires a described reference for image-to-image', () => {
    expect(validateKreaOptions({ mode: 'i2i' }).error).toContain('requires at least one described reference image');
    expect(validateKreaOptions({ mode: 'i2i', references: [{ description: 'a linen still life', strength: 0.6 }] }).error).toBeUndefined();
  });

  it('flags style strength that cannot take effect without references', () => {
    const compiled = compileKrea({ prompt: 'a quiet street', options: { styleStrength: 0.8 } });
    expect(auditKrea(compiled).some((gate) => gate.rule === 'style_strength_without_references')).toBe(true);
  });

  it('rejects a control-character prompt', () => {
    const compiled = compileKrea({ prompt: `a ${String.fromCharCode(7)} buzzer` });
    expect(auditKrea(compiled).some((gate) => gate.severity === 'critical' && gate.rule === 'control_characters')).toBe(true);
  });
});

describe('krea2 · pack', () => {
  /** 一次出稿一个团队目录：用完即删，不落临时垃圾。 */
  async function withRunDir<T>(fn: (runDir: string) => Promise<T>): Promise<T> {
    const runDir = await mkdtemp(join(tmpdir(), 'krea2-team-'));
    try {
      return await fn(runDir);
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  }

  it('passes its own readiness assertions', () => {
    expect(() => krea2Pack.assertReady?.()).not.toThrow();
  });

  it('declares a team plan whose roles the pack actually has', () => {
    const roles = krea2Pack.team?.hops.map((hop) => hop.role) ?? [];
    expect(roles).toEqual(['writer']);
  });

  it('fails without the generic runner instead of fabricating a prompt', async () => {
    const outcome = await krea2Pack.run({ input: 'a brass diving helmet on wet sand' }, {});
    expect(outcome.ok).toBe(false);
    expect(outcome.gates[0]?.rule).toBe('agent_runner_unavailable');
    expect(outcome.result.text).toBe('');
  });

  it('refuses to run a team without a host-provided run directory', async () => {
    const runAgent = vi.fn(async () => JSON.stringify({ prompt: 'should not be trusted' }));
    const outcome = await krea2Pack.run({ input: 'a brass diving helmet' }, { runAgent });
    expect(outcome.ok).toBe(false);
    expect(outcome.gates[0]?.rule).toBe('team_run_dir_unavailable');
    expect(runAgent).not.toHaveBeenCalled();
  });

  it('authors prompt text through the writer role', async () => {
    const runAgent = vi.fn(async (roleId: string) => {
      expect(roleId).toBe('writer');
      return JSON.stringify({ prompt: 'A brass diving helmet half-buried in wet sand, low overcast light, fine grain' });
    });
    await withRunDir(async (runDir) => {
      const outcome = await krea2Pack.run(
        { input: 'a brass diving helmet on wet sand', options: { krea2: { aspectRatio: '3:2' } } },
        { runAgent, runDir },
      );
      expect(outcome.ok).toBe(true);
      expect(outcome.result.text).toContain('brass diving helmet');
      expect(outcome.result.options.aspectRatio).toBe('3:2');
      expect(outcome.result.authoring).toBe('prompt-text-only');
      expect(outcome.advisories.join(' ')).toContain('no Krea account');
    });
  });

  it('leaves a reviewable artifact and board on disk instead of only text', async () => {
    const runAgent = vi.fn(async () => JSON.stringify({ prompt: 'a paper crane on a windowsill' }));
    await withRunDir(async (runDir) => {
      const outcome = await krea2Pack.run({ input: 'a paper crane' }, { runAgent, runDir });
      expect(outcome.ok).toBe(true);
      const artifact = await readFile(join(runDir, 'hop-01-writer.md'), 'utf8');
      expect(artifact).toContain('prompt-forge/artifact@1');
      expect(artifact).toContain('## 交付物');
      expect(artifact).toContain('sha256:');
      const board = await readFile(join(runDir, 'board.md'), 'utf8');
      expect(board).toContain('| 1 | writer |');
      expect(board).toContain('accepted');
      const events = await readFile(join(runDir, 'events.jsonl'), 'utf8');
      expect(events.trim().split('\n').length).toBeGreaterThanOrEqual(3);
    });
  });

  it('rejects invalid controls before calling the model', async () => {
    const runAgent = vi.fn(async () => '{"prompt":"should not run"}');
    const outcome = await krea2Pack.run({ input: 'anything', options: { krea2: { aspectRatio: '5:4' } } }, { runAgent });
    expect(runAgent).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    expect(outcome.gates[0]?.rule).toBe('invalid_options');
  });
});
