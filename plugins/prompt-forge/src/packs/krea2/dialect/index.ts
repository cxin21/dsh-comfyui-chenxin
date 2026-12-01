/** Krea 2 prompt-text dialect. This pack writes prompt text; it does not call Krea or render images. */
import type { DialectContract, DialectCapabilities, DialectConstraints, DialectAesthetics, PipelineInputLike } from '../../../kernel/dialect/contract.js';
import { registerDialect } from '../../../kernel/dialect/registry.js';
import { auditKrea } from '../audit/index.js';

export const KREA_ASPECT_RATIOS = ['1:1', '4:3', '3:2', '16:9', '2.35:1', '4:5', '2:3', '9:16'] as const;
export type KreaAspectRatio = (typeof KREA_ASPECT_RATIOS)[number];
export const KREA_MODES = ['t2i', 'i2i'] as const;
export type KreaMode = (typeof KREA_MODES)[number];
export const KREA_VARIANTS = ['large', 'medium'] as const;
export type KreaVariant = (typeof KREA_VARIANTS)[number];
export const KREA_RESOLUTIONS = ['1k', '2k'] as const;
export type KreaResolution = (typeof KREA_RESOLUTIONS)[number];

/** A reference described in words — this pack never receives image bytes. */
export interface KreaReference {
  description: string;
  /** 0–1, as authored by the caller; not verified against Krea's own slider range. */
  strength?: number;
}
export interface KreaOptions {
  aspectRatio?: KreaAspectRatio;
  resolution?: KreaResolution;
  variant?: KreaVariant;
  mode?: KreaMode;
  styleStrength?: number;
  seed?: number;
  references?: KreaReference[];
  exclusions?: string[];
}
export interface KreaSlots { prompt: string; options?: KreaOptions }
export interface CompiledKreaPrompt { text: string; prompt: string; options: KreaOptions; exclusions: string[] }

const SUPPORTED_KEYS = new Set(['aspectRatio', 'resolution', 'variant', 'mode', 'styleStrength', 'seed', 'references', 'exclusions']);
const MAX_REFERENCES = 4;
const MAX_EXCLUSIONS = 8;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function squashWhitespace(text: string): string {
  let out = '';
  let pending = false;
  for (const char of text.trim()) {
    if (char.trim() === '') { pending = out.length > 0; continue; }
    if (pending) out += ' ';
    out += char;
    pending = false;
  }
  return out;
}

function validateReferences(value: unknown): { references?: KreaReference[]; error?: string } {
  if (value === undefined) return { references: [] };
  if (!Array.isArray(value)) return { error: 'references must be an array of { description, strength? }' };
  if (value.length > MAX_REFERENCES) return { error: `at most ${MAX_REFERENCES} references are supported` };
  const references: KreaReference[] = [];
  for (const item of value) {
    if (!isRecord(item)) return { error: 'each reference must be an object with a non-empty description' };
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    if (!description) return { error: 'each reference must have a non-empty description' };
    const reference: KreaReference = { description };
    if (item.strength !== undefined) {
      if (typeof item.strength !== 'number' || !Number.isFinite(item.strength) || item.strength < 0 || item.strength > 1) {
        return { error: 'reference strength must be a finite number between 0 and 1' };
      }
      reference.strength = item.strength;
    }
    references.push(reference);
  }
  return { references };
}

function validateExclusions(value: unknown): { exclusions?: string[]; error?: string } {
  if (value === undefined) return { exclusions: [] };
  if (!Array.isArray(value)) return { error: 'exclusions must be an array of non-empty strings' };
  if (value.length > MAX_EXCLUSIONS) return { error: `at most ${MAX_EXCLUSIONS} exclusions are supported` };
  const seen = new Set<string>();
  const exclusions: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) return { error: 'each exclusion must be a non-empty string' };
    const trimmed = squashWhitespace(item);
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    exclusions.push(trimmed);
  }
  return { exclusions };
}

export function validateKreaOptions(value: unknown): { options?: KreaOptions; error?: string } {
  if (value == null) return { options: {} };
  if (!isRecord(value)) return { error: 'options must be an object' };
  const unknown = Object.keys(value).filter((key) => !SUPPORTED_KEYS.has(key));
  if (unknown.length) return { error: `unsupported Krea 2 option(s): ${unknown.join(', ')}` };
  const options: KreaOptions = {};
  if (value.aspectRatio !== undefined) {
    if (typeof value.aspectRatio !== 'string' || !(KREA_ASPECT_RATIOS as readonly string[]).includes(value.aspectRatio)) {
      return { error: `aspectRatio must be one of ${KREA_ASPECT_RATIOS.join(', ')}` };
    }
    options.aspectRatio = value.aspectRatio as KreaAspectRatio;
  }
  if (value.resolution !== undefined) {
    if (typeof value.resolution !== 'string' || !(KREA_RESOLUTIONS as readonly string[]).includes(value.resolution)) {
      return { error: `resolution must be one of ${KREA_RESOLUTIONS.join(', ')}` };
    }
    options.resolution = value.resolution as KreaResolution;
  }
  if (value.variant !== undefined) {
    if (typeof value.variant !== 'string' || !(KREA_VARIANTS as readonly string[]).includes(value.variant)) {
      return { error: `variant must be one of ${KREA_VARIANTS.join(', ')}` };
    }
    options.variant = value.variant as KreaVariant;
  }
  if (value.mode !== undefined) {
    if (typeof value.mode !== 'string' || !(KREA_MODES as readonly string[]).includes(value.mode)) {
      return { error: `mode must be one of ${KREA_MODES.join(', ')}` };
    }
    options.mode = value.mode as KreaMode;
  }
  if (value.styleStrength !== undefined) {
    if (typeof value.styleStrength !== 'number' || !Number.isFinite(value.styleStrength) || value.styleStrength < 0 || value.styleStrength > 1) {
      return { error: 'styleStrength must be a finite number between 0 and 1' };
    }
    options.styleStrength = value.styleStrength;
  }
  if (value.seed !== undefined) {
    if (typeof value.seed !== 'number' || !Number.isSafeInteger(value.seed) || value.seed < 0) return { error: 'seed must be a non-negative safe integer' };
    options.seed = value.seed;
  }
  const refs = validateReferences(value.references);
  if (refs.error) return { error: refs.error };
  options.references = refs.references ?? [];
  const exclusions = validateExclusions(value.exclusions);
  if (exclusions.error) return { error: exclusions.error };
  options.exclusions = exclusions.exclusions ?? [];
  if (options.mode === 'i2i' && (options.references?.length ?? 0) === 0) {
    return { error: 'mode "i2i" requires at least one described reference image' };
  }
  return { options };
}

/**
 * Krea 2 exposes its controls in a web UI rather than as prompt flags, so the compiled
 * `text` stays plain natural language: structured options travel beside it, never inside it.
 * Exclusions cannot be verified as a negative-prompt field, so they are appended as a plain
 * trailing clause instead of inventing syntax that may not exist.
 */
export function compileKrea(slots: KreaSlots): CompiledKreaPrompt {
  if (!slots || typeof slots.prompt !== 'string' || !slots.prompt.trim()) throw new Error('prompt must be a non-empty string');
  const checked = validateKreaOptions(slots.options);
  if (checked.error) throw new Error(checked.error);
  const options = checked.options ?? {};
  const prompt = squashWhitespace(slots.prompt);
  const exclusions = options.exclusions ?? [];
  const text = exclusions.length ? `${prompt} Avoid: ${exclusions.join(', ')}.` : prompt;
  return { text, prompt, options, exclusions };
}

export const KREA_CAPABILITIES: DialectCapabilities = {
  native_negative: false,
  supports_audio: false,
  supports_dialogue: false,
  camera_axes: 0,
  media_targets: ['image'],
  aspect_ratios: [...KREA_ASPECT_RATIOS],
  duration_range: [0, 0],
  max_prompt_chars: 0,
  budget_quality_cap: 0,
};
export const KREA_CONSTRAINTS: DialectConstraints = {
  validate(input) {
    if (!input || typeof input !== 'object') return [{ rule: 'input_shape', target: 'krea2', severity: 'critical', detail: 'Expected a prompt request object.' }];
    return [];
  },
};
export const KREA_AESTHETICS: DialectAesthetics = {
  forbidden_words: [],
  few_shot_examples: [{ input: 'A quiet greenhouse at dawn', output: 'A quiet greenhouse at dawn, dew beading on the glass roof, soft morning haze, fern silhouettes, muted greens, photographic' }],
  style_hints: [
    'Describe subject, setting, composition, light, colour and material concretely; Krea 2 responds to plain descriptive language rather than parameter syntax.',
    'Keep the prompt body free of aspect-ratio, strength or seed tokens: those are separate controls in the Krea 2 interface.',
  ],
};

function normalize(input: PipelineInputLike): ReturnType<DialectContract<KreaSlots, CompiledKreaPrompt>['normalize']> {
  const raw = isRecord(input.slots) ? input.slots : input.formFields;
  if (!isRecord(raw)) return { error: 'Krea 2 input must provide slots or formFields with prompt text' };
  const prompt = raw.prompt ?? raw.text;
  if (typeof prompt !== 'string' || !prompt.trim()) return { error: 'prompt must be a non-empty string' };
  const options = raw.options ?? Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'prompt' && key !== 'text'));
  const checked = validateKreaOptions(options);
  if (checked.error) return { error: checked.error };
  return { value: { prompt, options: checked.options }, stage: input.stage };
}

export const kreaDialect: DialectContract<KreaSlots, CompiledKreaPrompt> = {
  id: 'krea2',
  label: 'Krea 2 prompt authoring',
  auditOnlyOk: true,
  normalize,
  compile: compileKrea,
  audit(compiled) {
    return {
      gates: auditKrea(compiled),
      assumptions: [
        'Authoring only: this pack does not submit jobs or render images on krea.ai.',
        'Structured options map to Krea 2 interface controls; slider ranges and acceptance were not verified against a live account.',
      ],
    };
  },
  targetSlotHint: 'image.prompt',
  capabilities: KREA_CAPABILITIES,
  constraints: KREA_CONSTRAINTS,
  aesthetics: KREA_AESTHETICS,
};
registerDialect(kreaDialect);
