/**
 * Manifest compatibility gate（2026-11-23，DSH 0.2.2-rc.5）。
 *
 * ## 为什么需要它
 * DSH 在挂载 profile / preset 的每一行之前跑一次兼容性预检
 * （`dsh-app-boot/src/compatibility-preflight.ts` → `plugin-compatibility.ts`）。
 * 规则是：**manifest 有 `engines.dsh` 就只看它，peerDependencies 被完全忽略**；
 * 没有 `engines.dsh` 时，逐个校验所有 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*`
 * 的 peer 范围是否 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`。
 *
 * 不满足的行走 `deny(row, reason)`：`row.disabled = true`，然后往 stderr 写一行
 * `dsh: disabling profile plugin …`。而 `auditRows()` 的第一行是
 * `if (entry.disabled) continue;` —— 被禁用的行**既不进 failed 也不进 pending**，
 * 于是 `agentPresets.list()` 的 `broken` 是空的：预设 UI 显示健康、能选中、不报错，
 * 但这一行的工具一个都没注册。
 *
 * 这正是 2026-11-23 那场「预设里明明有 prompt-forge，但 14 个工具全不见」的根因：
 * 四个 peer 写着 `^0.1.1-rc.2`（写插件时的 host 版本），而运行时早已是 0.2.2-rc.5。
 * `verify:host-shape` 抓不到它——那个脚本直接 import dist，**绕过了预检**。
 *
 * ## 这个闸门守什么
 * 读**本机正在运行的那个 dsh** 的版本，用与 host 完全相同的判定语义复核本包 manifest，
 * 断言它会被放行。host 一升级、本包 manifest 一漂移，这里就红。
 *
 * 用法：npm run verify:manifest-compat
 * Exit：0 = 会被放行，1 = 会被静默禁用，0（SKIP）= 找不到运行时版本。
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const manifestPath = new URL('../package.json', import.meta.url);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

/**
 * 桌面版把 dsh 装进 `app.asar`，普通 node 的 fs 看不到里面（只有 Electron 的虚拟文件系统
 * 拦截字符串路径）。这里内联一个最小 asar 读取器：找到路径里第一个以 `.asar` 结尾的段，
 * 从那里按 asar header 定位目标文件。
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

/** 运行时 dsh 版本：显式覆盖 > DSH_INSTALL_DIR（DSH 自己导出，可能在 asar 内）> 向上找 node_modules。 */
function runtimeVersion() {
  const override = process.env.DSH_RUNTIME_VERSION;
  if (typeof override === 'string' && override.trim() !== '') {
    return { version: override.trim(), path: 'DSH_RUNTIME_VERSION' };
  }

  const candidates = [];
  if (process.env.DSH_INSTALL_DIR) {
    candidates.push(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  }
  let dir = here;
  for (let i = 0; i < 12; i += 1) {
    candidates.push(join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
    const parent = join(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }

  for (const path of candidates) {
    let text;
    try {
      text = existsSync(path) ? readFileSync(path, 'utf8') : readFromAsar(path);
    } catch {
      text = undefined;
    }
    if (text === undefined) continue;
    try {
      const version = JSON.parse(text).version;
      if (typeof version === 'string' && version.trim() !== '') return { version, path };
    } catch {
      // 读不动就继续找下一个候选
    }
  }
  return undefined;
}

/** semver 不是本包的直接依赖（只作为传递依赖在 .pnpm 里）→ 按目录前缀定位，与 verify-host-shape 同一手法。 */
async function loadSemver() {
  const pnpmRoot = new URL('../node_modules/.pnpm/', import.meta.url);
  if (!existsSync(pnpmRoot)) return undefined;
  const dir = readdirSync(pnpmRoot).find((d) => d.startsWith('semver@'));
  if (!dir) return undefined;
  const entry = new URL(`../node_modules/.pnpm/${dir}/node_modules/semver/index.js`, import.meta.url);
  if (!existsSync(entry)) return undefined;
  const mod = await import(entry.href);
  return mod.default ?? mod;
}

/**
 * 复刻 host 的 unmetRequirements（`dsh-app-boot/src/plugin-compatibility.ts`）。
 * 刻意逐行对齐：engines.dsh 独占判定；否则只认 @deepseek-ai/dsh 与 @deepseek-ai/dsh-*；
 * workspace:^ / workspace:~ / workspace:* 指当前运行时；其余空范围或非法范围算不满足。
 */
function unmetRequirements(semver, fields, version) {
  const satisfies = (range) =>
    typeof range === 'string' && range.trim() !== '' && semver.satisfies(version, range, { includePrerelease: true });

  const engines = fields.engines ?? {};
  if (Object.hasOwn(engines, 'dsh')) {
    const range = engines.dsh;
    if (typeof range !== 'string') throw new Error('engines.dsh must be a string');
    return satisfies(range) ? {} : { 'engines.dsh': range };
  }
  if (!Object.hasOwn(fields, 'peerDependencies')) return {};
  const unmet = {};
  for (const [name, range] of Object.entries(fields.peerDependencies)) {
    if (typeof range !== 'string') {
      throw new Error(`peerDependencies[${JSON.stringify(name)}] must be a string`);
    }
    if (name !== '@deepseek-ai/dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue;
    const requirement = ['workspace:^', 'workspace:~', 'workspace:*'].includes(range) ? version : range;
    if (!satisfies(requirement)) unmet[name] = range;
  }
  return unmet;
}

const runtime = runtimeVersion();
if (runtime === undefined) {
  console.error(
    'SKIP: 找不到本机运行的 dsh 版本（DSH_INSTALL_DIR 与 node_modules 都没有 @deepseek-ai/dsh/package.json）',
  );
  process.exit(0);
}
const semver = await loadSemver();
if (semver === undefined) {
  console.error('SKIP: 找不到 semver（node_modules/.pnpm 里没有 semver@*）');
  process.exit(0);
}

console.log(`manifest : ${manifest.name}@${manifest.version}`);
console.log(`runtime  : dsh ${runtime.version}  (${runtime.path})`);
console.log(`engines  : ${JSON.stringify(manifest.engines ?? {})}`);

let unmet;
try {
  unmet = unmetRequirements(semver, manifest, runtime.version);
} catch (error) {
  console.error(`FAIL: manifest 的 dsh 要求无法校验：${error.message}`);
  console.error('      host 会以 "its declared dsh requirements cannot be validated" 拒绝这一行。');
  process.exit(1);
}

const keys = Object.keys(unmet);
if (keys.length === 0) {
  const basis = Object.hasOwn(manifest.engines ?? {}, 'dsh')
    ? `engines.dsh: ${manifest.engines.dsh}`
    : 'peerDependencies 全部满足';
  console.log(`OK: 兼容性预检会放行（${basis}）`);
  process.exit(0);
}

console.error('FAIL: 兼容性预检会把这一行整行禁用（row.disabled = true），');
console.error('      被禁用的行在 auditRows 里被直接跳过 → 预设 UI 健康、不报错、工具全部不注册。');
console.error(`      运行时 dsh ${runtime.version} 不满足：`);
for (const [name, range] of Object.entries(unmet)) {
  console.error(`        ${name}: ${range}`);
}
console.error('      修法：给 package.json 加 engines.dsh（独占判定，peer 被忽略），');
console.error(`      例如 "engines": { "dsh": ">=${runtime.version} <0.3.0", "node": ">=18" }`);
process.exit(1);
