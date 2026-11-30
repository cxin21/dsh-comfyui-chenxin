# Midjourney pack (authoring only)

The `midjourney` pack is a prompt-writing dialect. It does **not** call a Midjourney account, web/API endpoint, Discord bot, queue, or image renderer. Successful output means the pack authored, compiled, and locally audited prompt text only; it is not evidence that the remote service accepts the syntax or has generated an image.

## Activation

The pack is registered in `src/plugin/registry.ts` by one `midjourneyPack` entry. Its model-specific implementation is confined to `src/packs/midjourney/`; no Midjourney-specific changes were required in the kernel or tool implementations. This pack authors prompt text only and does not invoke a remote Midjourney service or renderer.

## Input and output

`pack.run` expects a non-empty `PackInput.input` visual description. Supported options can be placed directly in `PackInput.options` or under `PackInput.options.midjourney`:

| Option | Compiled text | Local validation |
| --- | --- | --- |
| `aspectRatio: "16:9"` | `--ar 16:9` | Positive numeric `W:H` ratio |
| `chaos: number` | `--chaos N` | Finite, non-negative number |
| `stylize: number` | `--stylize N` | Finite, non-negative number |
| `quality: number` | `--quality N` | Finite, non-negative number |
| `seed: number` | `--seed N` | Non-negative safe integer |
| `raw: true` | `--raw` | Boolean |
| `negative: string` | `--no TEXT` | Non-empty string |

These checks validate only the request's data shape, not model/version-specific accepted ranges. The `--ar` spelling is documented by Midjourney alongside `--aspect`; the pack intentionally compiles to the shorter `--ar` spelling. The parameter subset is not an exhaustive list of Midjourney features. Unrecognized structured options fail rather than silently disappearing. Inline flags are checked conservatively by the audit, but only structured options are deterministically compiled by the pack.

The pack requires the generic `PackDeps.runAgent` role runner. If absent, it returns an explicit critical gate and does not manufacture a prompt. Writer failure, empty output, invalid options, and cancellation are also reported as failures. The output result is `{ text, prompt, options, authoring: "prompt-text-only" }`; it includes an explicit authoring-only marker.

## Audit and readiness

The deterministic audit checks empty prompts, disallowed control characters, repeated/unverified inline parameter names, and a local 6000-character review threshold. The threshold is a conservative pack review heuristic, **not** a claimed Midjourney service limit. The capability field `max_prompt_chars` is left at `0` to avoid asserting an unverified remote ceiling. `assertReady()` runs a local compiler/audit invariant and verifies this pack's own dialect, writer, capability declaration, and authoring notes; it performs no network or service check.

## Syntax references and verification boundary

The dialect's small supported flag set is based on Midjourney's public documentation:

- [Parameter List](https://docs.midjourney.com/hc/en-us/articles/32859204029709-Parameter-List)
- [Prompt Basics](https://docs.midjourney.com/hc/en-us/articles/32023408776205-Prompt-Basics/)
- [Aspect Ratio](https://docs.midjourney.com/hc/en-us/articles/31894244298125-Aspect-Ratio)

These pages can change. The parameter-list page could not be fetched during implementation because the site returned a Cloudflare challenge; consequently this pack makes no claim about current parameter ranges, account entitlements, model-specific compatibility, image references, or remote acceptance. Verify option values against the active Midjourney documentation before submitting a prompt.
