#!/usr/bin/env node
/**
 * 迁移工具：把 src/ 与 tests/ 下所有 TS 文件的相对 import 按映射重算。
 *
 * 用法：
 *   node scripts/migrate-imports.mjs <mapping.json> [--dry]
 *
 * mapping.json 形如：
 *   { "src/pe-framework/llm/cancel.ts": "src/kernel/llm/cancel.ts", ... }
 *
 * 键与值都是 repo 根（插件根）相对路径，正斜杠。
 * 只重写 `from '...'` / `import('...')` 中以 . 开头且解析后落在映射表里的说明符；
 * 解析不到的直接跳过（不改外部包名）。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const mappingPath = process.argv[2];
const dry = process.argv.includes('--dry');
if (!mappingPath) {
  console.error('用法: node scripts/migrate-imports.mjs <mapping.json> [--dry]');
  process.exit(2);
}
const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));

// 归一化：去掉可能的 ./ 前缀，统一正斜杠
const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.posix.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** 把一个相对说明符（含 .js 后缀）解析为 repo 相对 .ts 路径；失败返回 null */
function resolveSpecifier(importerRel, spec) {
  if (!spec.startsWith('.')) return null;
  const importerDir = path.posix.dirname(importerRel);
  let joined = path.posix.normalize(path.posix.join(importerDir, spec));
  // .js → .ts（本仓库 TS ESM 约定）
  if (joined.endsWith('.js')) joined = joined.slice(0, -3) + '.ts';
  else if (joined.endsWith('.ts')) {
    /* 已是 .ts */
  } else {
    // 无扩展名：先试 .ts，再试 /index.ts
    if (fs.existsSync(path.join(root, joined + '.ts'))) joined = joined + '.ts';
    else if (fs.existsSync(path.join(root, joined + '/index.ts'))) joined = joined + '/index.ts';
    else return null;
  }
  return joined;
}

/** 从 importer 指向 target(.ts) 的相对说明符，带 .js 后缀 */
function makeSpecifier(importerRel, targetRel) {
  const importerDir = path.posix.dirname(importerRel);
  let rel = path.posix.relative(importerDir, targetRel);
  if (!rel.startsWith('.')) rel = './' + rel;
  // index.ts 折叠成目录形式更稳定（但保留显式 index.js 也合法；这里保留显式，避免歧义）
  if (rel.endsWith('.ts')) rel = rel.slice(0, -3) + '.js';
  return rel;
}

const files = [...walk('src'), ...walk('tests')];
const REPORT = { filesChanged: 0, specifiersChanged: 0, unresolved: [], mapped: {} };

for (const f of files) {
  const rel = norm(f);
  const abs = path.join(root, rel);
  const src = fs.readFileSync(abs, 'utf8');
  let out = src;
  let changed = 0;

  // from '...' | from "..." | import('...')
  const re = /(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.[^'"]*)\2/g;
  out = out.replace(re, (whole, prefix, quote, spec) => {
    const target = resolveSpecifier(rel, spec);
    if (!target) return whole;
    const mapped = mapping[norm(target)];
    if (!mapped) return whole;
    const next = makeSpecifier(rel, norm(mapped));
    if (next === spec) return whole;
    changed += 1;
    REPORT.mapped[`${rel}: ${spec} → ${next}`] = true;
    return `${prefix}${quote}${next}${quote}`;
  });

  if (changed > 0) {
    REPORT.filesChanged += 1;
    REPORT.specifiersChanged += changed;
    if (!dry) fs.writeFileSync(abs, out);
  }
}

console.log(
  JSON.stringify(
    {
      dryRun: dry,
      filesScanned: files.length,
      filesChanged: REPORT.filesChanged,
      specifiersChanged: REPORT.specifiersChanged,
      sample: Object.keys(REPORT.mapped).slice(0, 15),
    },
    null,
    2,
  ),
);
