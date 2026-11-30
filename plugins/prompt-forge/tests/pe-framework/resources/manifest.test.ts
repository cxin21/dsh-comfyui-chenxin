import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setPresetRoot } from '../../../src/kernel/resources/resolve.js';
import { assertKnowledge, assertAnimaCatalog, assertH3Tokenizer } from '../../../src/kernel/resources/manifest.js';

let tmp: string;

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function writeResource(asset: string, contents: string, packId = 'test-pack'): string {
  const dir = join(tmp, 'assets', 'packs', packId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, asset);
  writeFileSync(file, contents);
  return file;
}

function writeManifest(value: unknown, packId = 'test-pack'): void {
  writeResource('manifest.json', JSON.stringify(value), packId);
}

function writeAnimaFixture(opts: {
  checksum?: string;
  omitChecksum?: boolean;
  omitManifest?: boolean;
  catalogContent?: string;
}): void {
  const knowledge = join(tmp, 'skills', 'anima-prompt-v1', 'knowledge');
  mkdirSync(knowledge, { recursive: true });
  writeFileSync(join(knowledge, 'tag-catalog.sqlite'), opts.catalogContent ?? 'fake-catalog-bytes');
  if (!opts.omitManifest) {
    const manifest: Record<string, unknown> = { content_filters: false, output: { path: 'tag-catalog.sqlite' } };
    if (!opts.omitChecksum) {
      (manifest.output as Record<string, unknown>).checksum = opts.checksum ?? sha256(join(knowledge, 'tag-catalog.sqlite'));
    }
    writeFileSync(join(knowledge, 'manifest.json'), JSON.stringify(manifest));
  }
}

function writeH3Fixture(opts: { snapshotId?: string; withTokenizer?: boolean; omitManifest?: boolean }): void {
  const knowledge = join(tmp, 'skills', 'minimax-h3-prompt', 'knowledge');
  mkdirSync(knowledge, { recursive: true });
  if (!opts.omitManifest) {
    writeFileSync(join(knowledge, 'manifest.json'), JSON.stringify({ schema_version: 1, snapshot_id: opts.snapshotId ?? 'h3-qwen3-vl' }));
  }
  if (opts.withTokenizer !== false) writeFileSync(join(knowledge, 'tokenizer.json'), '{}');
}

describe('generic knowledge resource validation', () => {
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'pm-manifest-'));
    setPresetRoot(tmp);
  });
  afterEach(() => {
    setPresetRoot(undefined);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('rejects a declared resource whose asset is missing', () => {
    const result = assertKnowledge({
      resources: [{ kind: 'hf-tokenizer', skillDir: 'unused', asset: 'tokenizer.json', packId: 'missing-pack' }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('missing');
  });

  it('rejects a catalog digest mismatch declared in the resource manifest', () => {
    writeResource('tag-catalog.sqlite', 'actual catalog');
    writeManifest({ output: { checksum: '0'.repeat(64) } });
    const result = assertKnowledge({
      resources: [{ kind: 'catalog-sqlite', skillDir: 'unused', asset: 'tag-catalog.sqlite', packId: 'test-pack' }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('checksum mismatch');
  });

  it('rejects a tokenizer snapshot mismatch against the declared snapshot id', () => {
    writeResource('tokenizer.json', '{}');
    writeManifest({ snapshot_id: 'snapshot-on-disk' });
    const result = assertKnowledge({
      resources: [{
        kind: 'hf-tokenizer', skillDir: 'unused', asset: 'tokenizer.json', packId: 'test-pack', snapshotId: 'expected-snapshot',
      }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('snapshot mismatch');
  });

  it('accepts catalog, tokenizer, and rubric resources declared by a pack', () => {
    const catalog = writeResource('tag-catalog.sqlite', 'catalog bytes');
    writeResource('tokenizer.json', '{}');
    writeManifest({ output: { checksum: sha256(catalog) }, snapshot_id: 'qwen-snapshot' });
    let rubricLoaded = false;
    const result = assertKnowledge({
      resources: [
        { kind: 'catalog-sqlite', skillDir: 'unused', asset: 'tag-catalog.sqlite', packId: 'test-pack' },
        { kind: 'hf-tokenizer', skillDir: 'unused', asset: 'tokenizer.json', packId: 'test-pack', snapshotId: 'qwen-snapshot' },
        { kind: 'rubric', id: 'quality-rubric', load: () => { rubricLoaded = true; return {}; } },
      ],
    });
    expect(result).toEqual({ ok: true });
    expect(rubricLoaded).toBe(true);
  });

  it('keeps existing pack compatibility adapters backed by generic checks', () => {
    const catalog = join(tmp, 'skills', 'anima-prompt-v1', 'knowledge');
    mkdirSync(catalog, { recursive: true });
    writeFileSync(join(catalog, 'tag-catalog.sqlite'), 'catalog');
    writeFileSync(join(catalog, 'manifest.json'), JSON.stringify({ output: { checksum: sha256(join(catalog, 'tag-catalog.sqlite')) } }));
    const tokenizer = join(tmp, 'skills', 'minimax-h3-prompt', 'knowledge');
    mkdirSync(tokenizer, { recursive: true });
    writeFileSync(join(tokenizer, 'tokenizer.json'), '{}');
    writeFileSync(join(tokenizer, 'manifest.json'), JSON.stringify({ snapshot_id: 'h3-qwen3-vl' }));
    expect(assertAnimaCatalog()).toEqual({ ok: true });
    expect(assertH3Tokenizer()).toEqual({ ok: true });
  });
});

describe('legacy pack adapters preserve existing manifest checks', () => {
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'pm-manifest-legacy-'));
    setPresetRoot(tmp);
  });
  afterEach(() => {
    setPresetRoot(undefined);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('anima: matching catalog digest passes', () => {
    writeAnimaFixture({});
    expect(assertAnimaCatalog()).toEqual({ ok: true });
  });

  it('anima: digest mismatch fails', () => {
    writeAnimaFixture({ checksum: 'deadbeef'.repeat(8), catalogContent: 'different-bytes' });
    const result = assertAnimaCatalog();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('mismatch');
  });

  it('anima: missing manifest or checksum fails', () => {
    writeAnimaFixture({ omitManifest: true });
    const noManifest = assertAnimaCatalog();
    expect(noManifest.ok).toBe(false);
    if (!noManifest.ok) expect(noManifest.reason).toContain('manifest');

    writeAnimaFixture({ omitChecksum: true });
    const noChecksum = assertAnimaCatalog();
    expect(noChecksum.ok).toBe(false);
    if (!noChecksum.ok) expect(noChecksum.reason).toContain('checksum');
  });

  it('h3: matching snapshot id and tokenizer pass', () => {
    writeH3Fixture({});
    expect(assertH3Tokenizer()).toEqual({ ok: true });
  });

  it('h3: wrong snapshot id, missing tokenizer, or missing manifest fails', () => {
    writeH3Fixture({ snapshotId: 'wrong-snapshot' });
    const wrongSnapshot = assertH3Tokenizer();
    expect(wrongSnapshot.ok).toBe(false);
    if (!wrongSnapshot.ok) expect(wrongSnapshot.reason).toContain('mismatch');

    rmSync(join(tmp, 'skills', 'minimax-h3-prompt', 'knowledge'), { recursive: true, force: true });
    writeH3Fixture({ withTokenizer: false });
    expect(assertH3Tokenizer().ok).toBe(false);

    rmSync(join(tmp, 'skills', 'minimax-h3-prompt', 'knowledge'), { recursive: true, force: true });
    writeH3Fixture({ omitManifest: true });
    const noManifest = assertH3Tokenizer();
    expect(noManifest.ok).toBe(false);
    if (!noManifest.ok) expect(noManifest.reason).toContain('manifest');
  });
});
