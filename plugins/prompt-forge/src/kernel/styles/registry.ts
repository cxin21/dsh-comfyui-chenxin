/**
 * 风格预设 registry（spec §4.2）——目录加载/去重/索引/过滤/查询，零 LLM。
 * 首次访问扫描 <plugin>/assets/style-presets/*.json 全量加载，逐条 validateStylePreset
 * （非法文件 throw，fail-fast 不静默丢弃）；重复 id：第二个及以后加 -N 后缀
 * （第 2 个 → id-2）+ advisory `style_preset_id_conflict:<原id>`；模块内缓存 load 结果。
 * 目录定位复用 resources/resolve.ts 的根路径注入机制（_presetRoot → DSH_COMFYUI_PRESET_ROOT
 * → import.meta.url 布局回溯，回溯点到 plugins/prompt-forge 段，无硬编码相对层级猜测）。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { getPresetRoot } from '../resources/resolve.js';
import { validateStylePreset, type StylePresetV2, type StyleCategory } from './schema.js';
import { resolveKnowledgePath } from '../resources/resolve.js';

export interface StylePackContext { readonly id: string; readonly styles?: { readonly dir: string } }
export interface StyleRegistryOptions { readonly pack?: StylePackContext; readonly packs?: readonly StylePackContext[] }
import type { Rating } from '../types.js';

const RATING_RANK: Record<Rating, number> = { safe: 0, sensitive: 1, explicit: 2 };

/** Model-neutral structural check; concrete pack IDs are validated at tool boundaries. */
export function assertAppliesToElements(preset: StylePresetV2, file: string): void {
  for (const target of preset.applies_to) {
    if (typeof target !== 'string' || target.trim() === '') throw new Error(`style preset invalid (${file}): applies_to contains an empty target`);
  }
}

const _cache = new Map<string, { presets: StylePresetV2[]; advisories: string[] }>();
const _byId = new Map<string, Map<string, StylePresetV2>>();

/** Shared presets live with the plugin; pack styles use the pack-owned logical overlay dir. */
export function stylePresetsDir(pack?: StylePackContext): string {
  if (pack) return resolveKnowledgePath({ skillDir: '', asset: pack.styles?.dir || 'styles', packId: pack.id });
  const configured = getPresetRoot()?.replace(/[\\/]+$/, '') || process.env.DSH_COMFYUI_PRESET_ROOT;
  if (configured) return join(configured, 'plugins', 'prompt-forge', 'assets', 'style-presets');
  try {
    const here = decodeURIComponent(import.meta.url.replace(/^file:\/\/\/?/, ''));
    const parts = here.split(/[\\/]/);
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i] === 'plugins' && parts[i + 1] === 'prompt-forge') {
        return join(parts.slice(0, i + 2).join(sep), 'assets', 'style-presets');
      }
    }
  } catch {
    /* fall through */
  }
  throw new Error(
    'stylePresetsDir: cannot locate plugins/prompt-forge/assets/style-presets (setPresetRoot / DSH_COMFYUI_PRESET_ROOT / preset layout)',
  );
}

export function loadStylePresets(options?: StyleRegistryOptions): { presets: StylePresetV2[]; advisories: string[] } {
  const shared = readStyleDirectory(stylePresetsDir());
  const packs = options?.pack ? [options.pack] : options?.packs ?? [];
  if (packs.length === 0) return shared;
  const merged = new Map(shared.presets.map((preset) => [preset.id, preset]));
  const advisories = [...shared.advisories];
  for (const pack of packs) {
    const overlay = readStyleDirectory(stylePresetsDir(pack));
    advisories.push(...overlay.advisories);
    for (const preset of overlay.presets) merged.set(preset.id, preset);
  }
  return { presets: [...merged.values()], advisories };
}

function readStyleDirectory(dir: string): { presets: StylePresetV2[]; advisories: string[] } {
  const cached = _cache.get(dir);
  if (!existsSync(dir)) {
    if (cached) return cached;
    const empty = { presets: [], advisories: [] };
    _cache.set(dir, empty);
    _byId.set(dir, new Map());
    return empty;
  }
  if (cached) return cached;
  const advisories: string[] = [];
  const presets: StylePresetV2[] = [];
  const seen = new Map<string, number>();
  const byId = new Map<string, StylePresetV2>();
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    } catch (e) {
      throw new Error(`style preset is not valid JSON (${file}): ${(e as Error)?.message ?? 'parse failed'}`);
    }
    const checked = validateStylePreset(raw);
    if (!checked.ok) throw new Error(`style preset invalid (${file}): ${checked.errors.join('; ')}`);
    let preset = checked.value;
    assertAppliesToElements(preset, file);
    const n = seen.get(preset.id) ?? 0;
    seen.set(preset.id, n + 1);
    if (n > 0) {
      advisories.push(`style_preset_id_conflict:${preset.id}`);
      preset = { ...preset, id: `${preset.id}-${n + 1}` };
    }
    presets.push(preset);
    if (!byId.has(preset.id)) byId.set(preset.id, preset);
  }
  const result = { presets, advisories };
  _cache.set(dir, result);
  _byId.set(dir, byId);
  return result;
}

export function getStylePreset(id: string, options?: StyleRegistryOptions): StylePresetV2 | undefined {
  return loadStylePresets(options).presets.find((preset) => preset.id === id);
}

export interface StylePresetFilter {
  category?: StyleCategory;
  /** 语义：preset.rating ≤ maxRating 才可见（序 safe < sensitive < explicit，spec §4.2） */
  maxRating?: Rating;
  appliesTo?: string;
  /** 匹配 id/name 子串（大小写不敏感） */
  query?: string;
}

export function listStylePresets(filter?: StylePresetFilter, options?: StyleRegistryOptions): StylePresetV2[] {
  const { presets } = loadStylePresets(options);
  const f = filter ?? {};
  const q = f.query?.toLowerCase();
  return presets.filter((p) => {
    if (f.category !== undefined && p.category !== f.category) return false;
    if (f.maxRating !== undefined && RATING_RANK[p.rating] > RATING_RANK[f.maxRating]) return false;
    if (f.appliesTo !== undefined && !p.applies_to.includes(f.appliesTo)) return false;
    if (q !== undefined && !p.id.toLowerCase().includes(q) && !p.name.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function stylePresetCount(options?: StyleRegistryOptions): number {
  return loadStylePresets(options).presets.length;
}
