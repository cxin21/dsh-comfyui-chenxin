// src/pe-framework/resources/manifest.ts — generic knowledge resource self-checks.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolveKnowledgePath } from './resolve.js';
import type { KnowledgeResourceSpec } from '../pack/knowledge-spec.js';

export type AssetCheck = { ok: true } | { ok: false; reason: string };

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function resourcePath(resource: KnowledgeResourceSpec, asset: string): string {
  return resolveKnowledgePath({
    skillDir: resource.skillDir ?? '',
    asset,
    packId: resource.packId,
  });
}

function checkResource(resource: KnowledgeResourceSpec): AssetCheck {
  if (resource.kind === 'rubric') {
    if (!resource.id || typeof resource.load !== 'function') {
      return { ok: false, reason: 'rubric resource requires id and load()' };
    }
    try {
      resource.load();
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: `rubric ${resource.id} load failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  if (!resource.skillDir || !resource.asset) {
    return { ok: false, reason: `${resource.kind} resource requires skillDir and asset` };
  }

  const assetPath = resourcePath(resource, resource.asset);
  if (!existsSync(assetPath)) return { ok: false, reason: `${resource.kind} resource missing: ${assetPath}` };

  let manifest: Record<string, unknown> | undefined;
  const manifestAsset = resource.manifestAsset ?? 'manifest.json';
  const manifestPath = resourcePath(resource, manifestAsset);
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    } catch (error) {
      return { ok: false, reason: `${resource.kind} manifest unreadable: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  if (resource.kind === 'catalog-sqlite') {
    if (!manifest) return { ok: false, reason: `catalog manifest missing: ${manifestPath}` };
    const output = manifest.output as Record<string, unknown> | undefined;
    const expected = output?.checksum ?? manifest.checksum;
    if (typeof expected !== 'string' || expected.length === 0) {
      return { ok: false, reason: 'catalog manifest has no checksum field' };
    }
    try {
      const actual = sha256File(assetPath);
      return expected.toLowerCase() === actual
        ? { ok: true }
        : { ok: false, reason: `catalog checksum mismatch (manifest=${expected} actual=${actual})` };
    } catch (error) {
      return { ok: false, reason: `catalog asset unreadable: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  if (resource.snapshotId !== undefined) {
    if (!manifest) return { ok: false, reason: `tokenizer manifest missing: ${manifestPath}` };
    if (manifest.snapshot_id !== resource.snapshotId) {
      return {
        ok: false,
        reason: `tokenizer snapshot mismatch (expected=${resource.snapshotId} actual=${String(manifest.snapshot_id ?? 'missing')})`,
      };
    }
  }
  return { ok: true };
}

/** Validate every resource declared by a pack. No model identity is interpreted here. */
export function assertKnowledge(spec: { readonly resources?: readonly KnowledgeResourceSpec[] }): AssetCheck {
  for (const resource of spec.resources ?? []) {
    try {
      const result = checkResource(resource);
      if (!result.ok) return result;
    } catch (error) {
      return { ok: false, reason: `${resource.kind} resource check failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { ok: true };
}

/** Compatibility adapters for packs not yet migrated to an inline resource declaration. */
export function assertAnimaCatalog(): AssetCheck {
  return assertKnowledge({
    resources: [{ kind: 'catalog-sqlite', skillDir: 'anima-prompt-v1', asset: 'tag-catalog.sqlite', packId: 'anima' }],
  });
}

/** Compatibility adapter; the snapshot id remains declared by the h3 pack. */
export function assertH3Tokenizer(): AssetCheck {
  return assertKnowledge({
    resources: [
      { kind: 'hf-tokenizer', skillDir: 'minimax-h3-prompt', asset: 'tokenizer.json', snapshotId: 'h3-qwen3-vl', packId: 'h3' },
    ],
  });
}
