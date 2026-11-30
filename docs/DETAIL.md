# ComfyUI Chenxin

DSH plugin form of the ComfyUI Chenxin toolkit. Install the bundle once; the
capabilities appear in **every** session regardless of which agent preset you
run. No preset roster entry, no machine-specific path rewrites.

## What it registers

| Row | Plugin | Provides |
|---|---|---|
| `comfyui-loader` | `loader.js` | Skill catalog entries `camera-image` / `camera-video` / `camera-multiview` (loaded on demand via the `skill` tool), CLI wrapper tools `camera_image` / `camera_video` / `camera_multiview` (registered only when the local Python venv is ready), and a compact system-prompt route hint. Watches `skills/` for edits and refreshes the catalog live. |
| `prompt-forge` | `plugins/prompt-forge/dist/src/plugin/index.js` | Prompt authoring tools: `prompt_author`, `prompt_compile`, `prompt_audit`, `prompt_expand`, `prompt_reverse`, `prompt_feedback`, `catalog_search`, `catalog_artist_add`, `catalog_relations`, `catalog_build`, `minimax_scenario`, `profile_list`, `style_save`, `style_list`. |

## Setup

One-time per machine (creates `.venv` with the three console scripts and
builds prompt-forge dist):

- Windows: `powershell -ExecutionPolicy Bypass -File scripts/setup.ps1`
- macOS/Linux: `bash scripts/setup.sh`

Without the venv the skills still load; only the CLI wrapper tools are
skipped (a setup hint is printed to the console).

## Configuration

Edit in your patch layer (survives upgrades):

```yaml
- id: comfyui-loader
  config:
    presetRoot: null     # absolute path override; null = auto-discovery
    routeHint: true      # false suppresses the system-prompt route hint
```

## Dependency

Session infrastructure (bash / fs / skill / compaction / jobs) is provided by
your agent preset, not by this plugin. The standard preset supplies all of it.

## Migration from v1 (agent preset form)

v1 inserted a `preset-comfyui-chenxin` agent-preset declaration. v2 removes
it; the plugin rows replace the capability. `agent.cordis.yml`,
`preset.yml`, `scripts/render_patch.py` and `scripts/check_lockstep.py` are
kept as historical reference only and are no longer part of the bundle.
