/** Midjourney prompt-text dialect. This pack writes prompt syntax; it does not call Midjourney. */
import type { DialectContract, DialectCapabilities, DialectConstraints, DialectAesthetics, PipelineInputLike } from '../../../kernel/dialect/contract.js';
import { registerDialect } from '../../../kernel/dialect/registry.js';
import { auditMidjourney } from '../audit/index.js';

export interface MidjourneyOptions {
  aspectRatio?: string;
  chaos?: number;
  stylize?: number;
  quality?: number;
  seed?: number;
  raw?: boolean;
  negative?: string;
}
export interface MidjourneySlots { prompt: string; options?: MidjourneyOptions }
export interface CompiledMidjourneyPrompt { text: string; prompt: string; options: MidjourneyOptions }

const SUPPORTED_KEYS = new Set(['aspectRatio', 'chaos', 'stylize', 'quality', 'seed', 'raw', 'negative']);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function validateMidjourneyOptions(value: unknown): { options?: MidjourneyOptions; error?: string } {
  if (value == null) return { options: {} };
  if (!isRecord(value)) return { error: 'options must be an object' };
  const unknown = Object.keys(value).filter((key) => !SUPPORTED_KEYS.has(key));
  if (unknown.length) return { error: `unsupported Midjourney option(s): ${unknown.join(', ')}` };
  const options: MidjourneyOptions = {};
  if (value.aspectRatio !== undefined) {
    const ratio = value.aspectRatio;
    const sides = typeof ratio === 'string' ? ratio.split(':') : [];
    if (sides.length !== 2 || sides.some((side) => !side.trim() || !Number.isFinite(Number(side)) || Number(side) <= 0)) {
      return { error: 'aspectRatio must be a positive W:H ratio, e.g. 16:9' };
    }
    options.aspectRatio = ratio as string;
  }
  for (const key of ['chaos', 'stylize', 'quality'] as const) {
    const item = value[key];
    if (item !== undefined) {
      if (typeof item !== 'number' || !Number.isFinite(item) || item < 0) return { error: `${key} must be a finite non-negative number` };
      options[key] = item;
    }
  }
  if (value.seed !== undefined) {
    if (typeof value.seed !== 'number' || !Number.isSafeInteger(value.seed) || value.seed < 0) return { error: 'seed must be a non-negative safe integer' };
    options.seed = value.seed;
  }
  if (value.raw !== undefined) {
    if (typeof value.raw !== 'boolean') return { error: 'raw must be boolean' };
    options.raw = value.raw;
  }
  if (value.negative !== undefined) {
    if (typeof value.negative !== 'string' || !value.negative.trim()) return { error: 'negative must be a non-empty string when supplied' };
    options.negative = value.negative.trim();
  }
  return { options };
}

export function compileMidjourney(slots: MidjourneySlots): CompiledMidjourneyPrompt {
  if (!slots || typeof slots.prompt !== 'string' || !slots.prompt.trim()) throw new Error('prompt must be a non-empty string');
  const checked = validateMidjourneyOptions(slots.options);
  if (checked.error) throw new Error(checked.error);
  let prompt = '';
  let pendingSpace = false;
  for (const char of slots.prompt.trim()) {
    if (char.trim() === '') { pendingSpace = prompt.length > 0; continue; }
    if (pendingSpace) prompt += ' ';
    prompt += char;
    pendingSpace = false;
  }
  const o = checked.options ?? {};
  const parts = [prompt];
  if (o.aspectRatio) parts.push(`--ar ${o.aspectRatio}`);
  if (o.chaos !== undefined) parts.push(`--chaos ${o.chaos}`);
  if (o.stylize !== undefined) parts.push(`--stylize ${o.stylize}`);
  if (o.quality !== undefined) parts.push(`--quality ${o.quality}`);
  if (o.seed !== undefined) parts.push(`--seed ${o.seed}`);
  if (o.raw) parts.push('--raw');
  if (o.negative) parts.push(`--no ${o.negative}`);
  return { text: parts.join(' '), prompt, options: o };
}

export const MIDJOURNEY_CAPABILITIES: DialectCapabilities = {
  native_negative: true,
  supports_audio: false,
  supports_dialogue: false,
  camera_axes: 0,
  media_targets: ['image'],
  aspect_ratios: ['freeform W:H via --ar'],
  duration_range: [0, 0],
  max_prompt_chars: 0,
  budget_quality_cap: 0,
};
export const MIDJOURNEY_CONSTRAINTS: DialectConstraints = {
  validate(input) {
    if (!input || typeof input !== 'object') return [{ rule: 'input_shape', target: 'midjourney', severity: 'critical', detail: 'Expected a prompt request object.' }];
    return [];
  },
};
export const MIDJOURNEY_AESTHETICS: DialectAesthetics = {
  forbidden_words: [],
  few_shot_examples: [{ input: 'A quiet greenhouse at dawn', output: 'A quiet greenhouse at dawn, dew on glass, soft morning light, intimate editorial photograph' }],
  style_hints: ['Describe subject, setting, composition, light, materials, and visual treatment concretely.', 'Place structured parameters at the end of the prompt.'],
};

function normalize(input: PipelineInputLike): ReturnType<DialectContract<MidjourneySlots, CompiledMidjourneyPrompt>['normalize']> {
  const raw = isRecord(input.slots) ? input.slots : input.formFields;
  if (!isRecord(raw)) return { error: 'Midjourney input must provide slots or formFields with prompt text' };
  const prompt = raw.prompt ?? raw.text;
  if (typeof prompt !== 'string' || !prompt.trim()) return { error: 'prompt must be a non-empty string' };
  const options = raw.options ?? Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'prompt' && key !== 'text'));
  const checked = validateMidjourneyOptions(options);
  if (checked.error) return { error: checked.error };
  return { value: { prompt, options: checked.options }, stage: input.stage };
}

export const midjourneyDialect: DialectContract<MidjourneySlots, CompiledMidjourneyPrompt> = {
  id: 'midjourney',
  label: 'Midjourney prompt authoring',
  auditOnlyOk: true,
  normalize,
  compile: compileMidjourney,
  audit(compiled) { return { gates: auditMidjourney(compiled), assumptions: ['Authoring only: this pack does not submit jobs or render images.', 'Numeric parameter acceptance can vary with the active Midjourney model/version.'] }; },
  targetSlotHint: 'image.prompt',
  capabilities: MIDJOURNEY_CAPABILITIES,
  constraints: MIDJOURNEY_CONSTRAINTS,
  aesthetics: MIDJOURNEY_AESTHETICS,
};
registerDialect(midjourneyDialect);
