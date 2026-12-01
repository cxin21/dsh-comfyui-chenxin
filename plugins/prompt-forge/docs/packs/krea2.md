# Krea 2 pack (authoring only)

The `krea2` pack is a prompt-writing dialect for Krea 2 text-to-image and image-to-image authoring. It does **not** sign in to krea.ai, submit a job, consume credits, or render an image. Successful output means the pack authored, compiled, and locally audited prompt text only; it is not evidence that the remote service accepts the text or has produced a picture.

## Activation

The pack is registered in `src/plugin/registry.ts` by one `krea2Pack` entry. Its model-specific implementation is confined to `src/packs/krea2/`; the kernel and tool implementations needed no Krea-specific change. The pack declares no `profileTargets` because no `pe_train_krea2` profile exists — inventing one would create a phantom entry in profile listings.

## What makes this pack different from the Midjourney pack

Krea 2 is driven from a web interface. Aspect ratio, resolution, model variant, style strength and seed are **interface controls**, not tokens inside the prompt. The compiler therefore leaves the prompt body as plain natural language and returns the controls beside it:

```json
{ "text": "…natural-language prompt…", "prompt": "…same body…", "options": { "aspectRatio": "16:9" }, "exclusions": [] }
```

Writing `--ar 16:9` or an equivalent pseudo-flag into the body would be treated as literal descriptive text, so the pack never does that and the audit reports such usage when the writer sneaks a flag in.

## Input and output

`pack.run` expects a non-empty `PackInput.input` visual description. Options may sit directly in `PackInput.options` or under `PackInput.options.krea2`:

| Option | Local validation | Notes |
| --- | --- | --- |
| `aspectRatio` | one of `1:1`, `4:3`, `3:2`, `16:9`, `2.35:1`, `4:5`, `2:3`, `9:16` | anything else is rejected rather than guessed |
| `resolution` | `1k` or `2k` | |
| `variant` | `large` (photographic) or `medium` (illustration/anime) | recorded as a control, never baked into wording |
| `mode` | `t2i` or `i2i` | `i2i` requires at least one reference |
| `styleStrength` | finite number, 0–1 | emitting it without references is flagged, not silently dropped |
| `seed` | non-negative safe integer | |
| `references` | at most 4 `{ description, strength? }` | reference images arrive as **written descriptions**; the pack never receives image bytes |
| `exclusions` | at most 8 non-empty strings, case-insensitively deduplicated | appended as a plain trailing clause |

Unrecognized keys fail the request instead of disappearing. The pack requires the generic `PackDeps.runAgent` role runner; when absent it returns an explicit `agent_runner_unavailable` gate and does not manufacture a prompt. Writer failure, empty output, invalid options and cancellation are reported the same way. The result carries `authoring: "prompt-text-only"`.

## Negative prompts and exclusions

Whether Krea 2 exposes a negative-prompt field was **not verified**. The pack therefore sets `native_negative: false` and appends exclusions to the body as a readable clause —

```text
a paper crane Avoid: text, watermark.
```

— and every compiled prompt that carries exclusions gets an `important` gate `negative_exclusions_unverified` saying so. Review those clauses by hand before submitting. Nothing in this pack claims the remote service honours them.

## Audit and readiness

The deterministic audit checks an empty prompt, control characters, a 6000-character local review threshold, the unverified negative handling above, `i2i` without references, and `styleStrength` without references. The 6000-character threshold is a conservative pack heuristic, **not** a Krea limit, which is why `max_prompt_chars` stays `0`.

`assertReady()` runs a local compiler/audit invariant plus checks of this pack's own dialect, writer role, capability declaration and authoring notes. It performs no network or service check.

## Sources and verification boundary

The option set above was authored from a single third-party page, [krea2.io/zh](https://krea2.io/zh), which describes itself as a Krea 2 guide and is **not** Krea's own site. `https://www.krea.ai/models` could not be read during implementation (the request timed out), and no Krea 2 page exists under comfy.org. Consequently this pack makes no claim about current slider ranges, credit costs, account entitlements, the existence of a negative-prompt field, or remote acceptance. Verify every control against the live Krea 2 interface before submitting a prompt.
