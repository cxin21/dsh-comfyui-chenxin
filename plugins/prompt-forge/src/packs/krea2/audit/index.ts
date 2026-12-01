import type { AuditGate } from '../../../kernel/types.js';
import type { CompiledKreaPrompt } from '../dialect/index.js';

/** Deterministic checks only; no claim that krea.ai accepted the text. */
export function auditKrea(compiled: CompiledKreaPrompt): AuditGate[] {
  const gates: AuditGate[] = [];
  if (!compiled.prompt.trim()) gates.push({ rule: 'prompt_required', target: 'krea2', severity: 'critical', detail: 'Prompt text is empty.' });
  if ([...compiled.text].some((char) => {
    const code = char.charCodeAt(0);
    return code < 32 && code !== 9 && code !== 10 && code !== 13;
  })) {
    gates.push({ rule: 'control_characters', target: 'krea2', severity: 'critical', detail: 'Prompt contains unsupported control characters; remove them before submission.' });
  }
  if (compiled.text.length > 6000) {
    gates.push({ rule: 'prompt_length', target: 'krea2', severity: 'important', detail: `Prompt is ${compiled.text.length} characters; the pack's conservative review threshold is 6000 characters, not a claim about a Krea 2 limit.` });
  }
  if (compiled.exclusions.length) {
    gates.push({
      rule: 'negative_exclusions_unverified',
      target: 'krea2',
      severity: 'important',
      detail: 'Krea 2 was not verified to expose a negative-prompt field, so the exclusions were appended to the prompt body as a plain trailing clause instead of negative syntax; review them by hand before submitting.',
    });
  }
  const references = compiled.options.references ?? [];
  if (compiled.options.mode === 'i2i' && references.length === 0) {
    gates.push({ rule: 'reference_required', target: 'krea2', severity: 'critical', detail: 'Image-to-image authoring requires at least one described reference image.' });
  }
  if ((compiled.options.styleStrength ?? 0) > 0 && references.length === 0) {
    gates.push({
      rule: 'style_strength_without_references',
      target: 'krea2',
      severity: 'important',
      detail: 'styleStrength only has an effect when reference images are supplied; drop the value or describe the reference images.',
    });
  }
  return gates;
}
