import type { AuditGate } from '../../../kernel/types.js';
import type { CompiledMidjourneyPrompt } from '../dialect/index.js';

const ALLOWED_INLINE_FLAGS = new Set(['ar', 'aspect', 'chaos', 'c', 'stylize', 's', 'quality', 'q', 'seed', 'raw', 'no']);
function isFlagName(value: string): boolean {
  if (!value || value[0] < 'a' || value[0] > 'z') return false;
  return [...value].every((char) => (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9') || char === '-');
}

/** Deterministic checks only; no claim that a remote Midjourney service accepted the text. */
export function auditMidjourney(compiled: CompiledMidjourneyPrompt): AuditGate[] {
  const gates: AuditGate[] = [];
  if (!compiled.prompt.trim()) gates.push({ rule: 'prompt_required', target: 'midjourney', severity: 'critical', detail: 'Prompt text is empty.' });
  if ([...compiled.text].some((char) => {
    const code = char.charCodeAt(0);
    return code < 32 && code !== 9 && code !== 10 && code !== 13;
  })) gates.push({ rule: 'control_characters', target: 'midjourney', severity: 'critical', detail: 'Prompt contains unsupported control characters; remove them before submission.' });
  if (compiled.text.length > 6000) gates.push({ rule: 'prompt_length', target: 'midjourney', severity: 'important', detail: `Prompt is ${compiled.text.length} characters; the pack's conservative review threshold is 6000 characters, not a claim about a service limit.` });
  const seen = new Set<string>();
  for (const token of compiled.prompt.split(' ').filter(Boolean)) {
    if (!token.startsWith('--')) continue;
    const flag = token.slice(2).toLowerCase();
    if (!isFlagName(flag)) continue;
    if (!ALLOWED_INLINE_FLAGS.has(flag)) {
      gates.push({ rule: 'unverified_inline_flag', target: 'midjourney', severity: 'important', detail: `Inline flag --${flag} is not validated by this pack; remove it or confirm it against current Midjourney documentation.` });
    } else if (seen.has(flag)) {
      gates.push({ rule: 'duplicate_inline_flag', target: 'midjourney', severity: 'important', detail: `Inline flag --${flag} appears more than once; use the structured options field for supported flags.` });
    }
    seen.add(flag);
  }
  const structuredFlags: Array<[boolean, readonly string[]]> = [
    [compiled.options.aspectRatio !== undefined, ['ar', 'aspect']],
    [compiled.options.chaos !== undefined, ['chaos', 'c']],
    [compiled.options.stylize !== undefined, ['stylize', 's']],
    [compiled.options.quality !== undefined, ['quality', 'q']],
    [compiled.options.seed !== undefined, ['seed']],
    [compiled.options.raw === true, ['raw']],
    [compiled.options.negative !== undefined, ['no']],
  ];
  for (const [enabled, aliases] of structuredFlags) {
    if (enabled && aliases.some((alias) => seen.has(alias))) {
      gates.push({ rule: 'duplicate_inline_flag', target: 'midjourney', severity: 'important', detail: `Prompt text already contains --${aliases[0]} while the same parameter is also set in structured options.` });
    }
  }
  return gates;
}
