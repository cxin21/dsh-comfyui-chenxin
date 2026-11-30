import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import { resolve as pathResolve } from 'node:path';
import { getPack } from '../plugin/registry.js';
import type { Config } from '../plugin/config.js';

type LogCtx = { logger?: { info?: (msg: string) => void } };
const logInfo = (ctx: Context | null, msg: string) => (ctx as unknown as LogCtx | undefined)?.logger?.info?.(msg);

/** 取选定 pack 的构建面；缺失或未就绪时显式报错。 */
function packBuild(target: string) {
  const pack = getPack(target);
  if (!pack || pack.status !== 'ready') throw new Error(`DIALECT_NOT_AVAILABLE: ${target} pack 未就绪`);
  if (!pack.knowledge?.build) throw new Error(`${target} pack 未提供 knowledge.build（目录构建面缺失）`);
  return pack.knowledge.build;
}

/** 默认路径来自选定 pack 声明（工具层不再写死 skillDir/asset）。 */
function defaults(target: string): { source: string; output: string; manifest: string } {
  const d = packBuild(target).defaults();
  return { source: d.source, output: d.output, manifest: d.manifest };
}

function defaultSource(target: string): string {
  return defaults(target).source;
}
function defaultOutput(target: string): string {
  return defaults(target).output;
}
function defaultManifest(target: string): string {
  return defaults(target).manifest;
}

/**
 * catalog_build —— anima-prompt-v1 `catalog build` 动作的替代面（Stage 1 skill-merge）。
 * 默认路径全部经 resolveKnowledgePath 推导（无硬编码）：Stage 2 把 knowledge 目录
 * 迁到 assets/knowledge/ 时本工具无需改动。
 * manifest 仅跟随默认就地重建（output == 默认 tag-catalog.sqlite）时更新；
 * 自定义 output 不写 manifest，避免污染真实资产清单。
 * 纯库零日志；本层只打 action 摘要。
 */
export function registerCatalogBuildTool(ctx: Context, _config: Config) {
  return defineTool({
    name: 'catalog_build',
    description:
      '通过选定 pack 的 knowledge.build 重建其 catalog（临时文件 → FTS5 填充 → VACUUM → 原子替换）；默认使用该 pack 的来源、输出与 manifest 路径。target 缺省为 anima。',
    parameters: {
      target: { type: 'string', default: 'anima', description: '目标 pack id（默认 anima）' },
      source: { type: 'string', description: '源 tags.sqlite 路径（resolveKnowledgePath default，见根路径注入）' },
      output: {
        type: 'string',
        description: '输出 tag-catalog.sqlite 路径（resolveKnowledgePath default，见根路径注入）',
      },
    },
    output: {
      schema: { type: 'string', description: 'Envelope JSON {ok, stats?, errors?}' },
      render: (_a, v) => [{ type: 'text', text: v }],
    },
    async execute(args: { target?: string; source?: string; output?: string }) {
      const target = String(args.target || 'anima').trim();
      const build = packBuild(target);
      const sourcePath = args.source?.trim() ? pathResolve(args.source) : defaultSource(target);
      const writtenOutput = args.output?.trim() ? pathResolve(args.output) : defaultOutput(target);
      const outputPath = writtenOutput;
      // manifest 仅当目标是默认 knowledge catalog（就地重建）时更新；
      // win32（NTFS 默认不区分大小写）用 case-insensitive 比较，避免大小写差异把自定义 output 误判成默认
      const sameAsDefault =
        process.platform === 'win32'
          ? pathResolve(outputPath).toLowerCase() === pathResolve(defaultOutput(target)).toLowerCase()
          : pathResolve(outputPath) === pathResolve(defaultOutput(target));
      const manifestPath = sameAsDefault ? defaultManifest(target) : undefined;
      try {
        const stats = build.build({ sourcePath, outputPath, manifestPath });
        logInfo(
          ctx,
          `[prompt-forge] catalog_build action=build records=${stats.records} names=${stats.names} ftsRows=${stats.ftsRows} output=${outputPath}`,
        );
        return JSON.stringify({
          ok: true,
          stats,
          source: sourcePath,
          output: outputPath,
          manifest: manifestPath ?? null,
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const code = /not found/i.test(message)
          ? 'input_file_missing'
          : /must not overwrite source/i.test(message)
            ? 'argument_error'
            : 'catalog_build_failed';
        logInfo(ctx, `[prompt-forge] catalog_build failed code=${code} ${message}`);
        return JSON.stringify({ ok: false, errors: [{ code, message }] });
      }
    },
  });
}
