/**
 * Host export gate（2026-11-23，DSH 0.2.2-rc.5）。
 *
 * ## 为什么需要它
 * 宿主按**自己的版本**解析插件对 `@deepseek-ai/dsh-*` 的裸导入：插件自己
 * node_modules 里的旧副本（0.1.1-rc.2）不会赢，赢的是宿主那份（0.2.2-rc.5）。
 * ESM 的命名导入在**链接期**解析——宿主包里少一个导出，整个插件模块图直接
 * `SyntaxError: The requested module '…' does not provide an export named '…'`。
 *
 * 而这个失败在 DSH 里是**看不见**的：
 *   * `Entry._init()` 把 import 异常 `ctx.logger.error(error); return;`（不设 fiber）；
 *   * `auditRows()` 只看到 `fiber === undefined`，报
 *     `prompt-forge (…): never started`，**不带原始异常**；
 *   * 嵌套在 preset 里的行失败时，宿主 stderr 不打印、也不落盘
 *     （app-boot 的 diagnostic 只覆盖顶层条目）。
 * 结果就是：预设能选、不报错，唯独这一行的工具一个都没有。
 *
 * 2026-11-23 的实际案例：宿主 dsh-settings 0.2.2-rc.5 已经不再导出
 * `settingsNamespace`（0.1.x 时代它只是「校验命名空间名」的纯函数），
 * 而插件 storage-v2.ts / prompt-author.ts / plugin/index.ts 三处静态 import 了它
 * → 14 个工具全灭、报 never started。见 docs/KNOWN-ISSUES.md #33。
 *
 * ## 这个闸门守什么
 * 扫**构建产物** dist/src 下的 .js（TS 已把 type-only import 全部擦掉，剩下的
 * 每一个命名导入都是运行时依赖），逐个核对宿主当前版本是否真的导出这个名字。
 * 宿主升级、插件加了新导入，这里就红。
 *
 * 用法：npm run verify:host-exports
 * Exit：0 = 宿主导出面齐全，1 = 有导入在宿主上不存在（链接期必炸），0（SKIP）= 找不到宿主运行时。
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const distRoot = new URL('../dist/src/', import.meta.url);
const pluginRoot = fileURLToPath(new URL('../', import.meta.url));

/**
 * 桌面版把 dsh 装进 `app.asar`，普通 node 的 fs 看不到里面（只有 Electron 的虚拟文件系统
 * 拦截字符串路径）。这里内联一个最小 asar 读取器（与 verify-manifest-compat 同一手法）：
 * 找到路径里第一个以 `.asar` 结尾的段，从那里按 asar header 定位目标文件。
 */
function readFromAsar(targetPath) {
  const segments = targetPath.split(/[\\/]/);
  const asarIndex = segments.findIndex((s) => s.endsWith('.asar'));
  if (asarIndex === -1) return undefined;
  const asarPath = segments.slice(0, asarIndex + 1).join('/');
  const inner = segments.slice(asarIndex + 1).join('/');
  if (!existsSync(asarPath)) return undefined;

  const fd = openSync(asarPath, 'r');
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(12);
    const baseOffset = 8 + head.readUInt32LE(4);
    const header = Buffer.alloc(headerSize);
    readSync(fd, header, 0, headerSize, 16);

    let node = JSON.parse(header.toString('utf8'));
    for (const part of inner.split('/').filter(Boolean)) {
      node = node.files?.[part];
      if (node === undefined) return undefined;
    }
    if (typeof node.offset !== 'string') return undefined;
    const body = Buffer.alloc(Number(node.size));
    readSync(fd, body, 0, body.length, baseOffset + Number(node.offset));
    return body.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** 读一个可能落在 asar 里的文本文件。 */
function readText(path) {
  try {
    if (existsSync(path)) return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  try {
    return readFromAsar(path);
  } catch {
    return undefined;
  }
}

/**
 * 宿主 @deepseek-ai 包目录：DSH_INSTALL_DIR 指向 `<…>/node_modules/@deepseek-ai/dsh`
 * （可能整体落在 app.asar 内），它的上一级就是 @deepseek-ai 目录。
 */
function hostScopeDir() {
  const override = process.env.DSH_INSTALL_DIR;
  const candidates = [];
  if (typeof override === 'string' && override.trim() !== '') {
    candidates.push(dirname(override.trim()));
  }
  let dir = here;
  for (let i = 0; i < 12; i += 1) {
    candidates.push(join(dir, 'node_modules', '@deepseek-ai'));
    const parent = dir.replace(/[\\/]+$/, '');
    if (parent === dir) break;
    dir = dirname(parent);
  }
  for (const dir_ of candidates) {
    const probe = join(dir_, 'dsh', 'package.json');
    if (readText(probe) !== undefined) return dir_;
  }
  return undefined;
}

/**
 * 从一个 ESM 文件里收集导出名。覆盖 host 包的常见写法：
 * `export { a, b as c }`、`export { x } from './y.js'`、`export * from './y.js'`、
 * `export const/function/class/async function X`。
 */
function collectExports(source, filePath, seen = new Set()) {
  const names = new Set();
  if (typeof source !== 'string') return names;

  for (const match of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(',')) {
      const token = part.trim();
      if (token === '') continue;
      const asMatch = token.match(/\bas\s+([A-Za-z_$][\w$]*)\s*$/);
      names.add(asMatch ? asMatch[1] : token.split(/\s+as\s+/)[0].trim());
    }
  }
  for (const match of source.matchAll(
    /export\s+(?:declare\s+)?(?:const|let|var|function\*?|async\s+function\*?|class)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    names.add(match[1]);
  }
  if (/export\s+default\b/.test(source)) names.add('default');

  // `export * from './x.js'` —— 递归收进被 re-export 的文件（只看同包内的相对路径）。
  for (const match of source.matchAll(/export\s+\*\s+from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = match[1];
    if (seen.has(spec)) continue;
    seen.add(spec);
    const child = join(dirname(filePath), spec);
    const childSource = readText(child);
    if (childSource !== undefined) {
      for (const name of collectExports(childSource, child, seen)) names.add(name);
    }
  }
  return names;
}

/** 宿主包的导出名集合 + 版本。 */
function hostPackageExports(scopeDir, packageName) {
  const pkgDir = join(scopeDir, packageName);
  const manifestText = readText(join(pkgDir, 'package.json'));
  if (manifestText === undefined) return undefined;
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    return undefined;
  }
  const entry = manifest.main ?? 'index.js';
  const entrySource = readText(join(pkgDir, entry));
  if (entrySource === undefined) return undefined;
  const names = collectExports(entrySource, join(pkgDir, entry));
  return { version: manifest.version, names };
}

/** 递归列出 dist/src 下的 .js 文件。 */
function listJsFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...listJsFiles(full));
    else if (name.endsWith('.js')) out.push(full);
  }
  return out;
}

const IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s+(?:([A-Za-z_$][\w$]*)\s*,\s*)?(?:\{([^}]*)\}|\*\s+as\s+[A-Za-z_$][\w$]*)?\s*from\s*['"](@deepseek-ai\/[^'"]+)['"]/g;

const distDir = fileURLToPath(distRoot);
if (!existsSync(distDir)) {
  console.log(`SKIP: 还没有构建产物（${relative(pluginRoot, distDir)} 不存在）——先 npm run build`);
  process.exit(0);
}

const files = listJsFiles(distDir);
if (files.length === 0) {
  console.log(`SKIP: ${relative(pluginRoot, distDir)} 下没有 .js 文件——先 npm run build`);
  process.exit(0);
}

/** 汇总：包名 → { 导入名 → 出现位置 } */
const usage = new Map();
for (const file of files) {
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(IMPORT_RE)) {
    const pkg = match[3];
    const named = (match[2] ?? '')
      .split(',')
      .map((part) => part.trim().split(/\s+as\s+/)[0].trim())
      .filter((name) => name !== '' && name !== 'type');
    if (named.length === 0) continue; // 默认导入 / namespace 导入不校验具名导出
    if (!usage.has(pkg)) usage.set(pkg, new Map());
    const perPackage = usage.get(pkg);
    for (const name of named) {
      if (!perPackage.has(name)) perPackage.set(name, []);
      perPackage.get(name).push(relative(pluginRoot, file).split(sep).join('/'));
    }
  }
}

if (usage.size === 0) {
  console.log('OK: 构建产物没有对 @deepseek-ai/* 的具名导入（无宿主导出面依赖）');
  process.exit(0);
}

const scopeDir = hostScopeDir();
if (scopeDir === undefined) {
  console.log('SKIP: 找不到宿主运行时（DSH_INSTALL_DIR / node_modules/@deepseek-ai）——无法核对导出面');
  process.exit(0);
}

const problems = [];
for (const [pkg, perPackage] of [...usage.entries()].sort()) {
  const packageName = pkg.replace(/^@deepseek-ai\//, '');
  const host = hostPackageExports(scopeDir, packageName);
  if (host === undefined) {
    problems.push(`${pkg}：宿主里读不到这个包的入口（${join(scopeDir, packageName)}）——无法核对导出面`);
    continue;
  }
  for (const [name, where] of [...perPackage.entries()].sort()) {
    if (host.names.has(name)) continue;
    problems.push(
      `${pkg}@${host.version} 不导出 \`${name}\`（${where[0]}）\n` +
        `    → ESM 链接期就会 SyntaxError：宿主包没有这个具名导出\n` +
        `    → 插件整棵模块图加载失败，preset 里的这一行报 "never started"，该行工具全部消失`,
    );
  }
}

if (problems.length > 0) {
  console.error('FAIL: 构建产物对宿主包的具名导入在宿主当前版本上不存在：');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('');
  console.error('修法：把该导入换成本地实现（不要静态 import 宿主包才会有的运行时导出），');
  console.error('     或等宿主提供该导出后升级 peer 范围再改回来。');
  process.exit(1);
}

console.log(
  `OK: 宿主导出面齐全（${[...usage.keys()].sort().join(', ')}）——${files.length} 个构建文件、${[...usage.values()].reduce((n, m) => n + m.size, 0)} 个具名导入全部命中`,
);
process.exit(0);
