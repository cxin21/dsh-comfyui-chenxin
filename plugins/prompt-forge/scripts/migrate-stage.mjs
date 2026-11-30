#!/usr/bin/env node
/**
 * 分阶段迁移：按 mapping.json 的一个子集（stage）搬文件，并全局重算相对 import。
 *
 * 用法：
 *   node scripts/migrate-stage.mjs scripts/mapping.json kernel [--dry]
 *   node scripts/migrate-stage.mjs scripts/mapping.json anima
 *   node scripts/migrate-stage.mjs scripts/mapping.json h3
 *   node scripts/migrate-stage.mjs scripts/mapping.json all
 *
 * stage 选择规则：目标路径前缀
 *   kernel → src/kernel/     anima → src/packs/anima/     h3 → src/packs/h3/
 *
 * 为什么不能只用「旧→新」的说明符映射：
 *   文件本身移位后相对基准也变了，即使被引用方没动，说明符也必须重算。
 *   所以这里对每个文件都用它【旧路径】解析、用【新路径】生成说明符。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const root = process.cwd()
const mappingPath = process.argv[2]
const stage = process.argv[3] || 'kernel'
const dry = process.argv.includes('--dry')
if (!mappingPath || !stage) {
  console.error('用法: node scripts/migrate-stage.mjs <mapping.json> <kernel|anima|h3|all> [--dry]')
  process.exit(2)
}

const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'))
const PREFIX = { kernel: 'src/kernel/', anima: 'src/packs/anima/', h3: 'src/packs/h3/', all: '' }[stage]
if (PREFIX === undefined) {
  console.error(`未知 stage: ${stage}`)
  process.exit(2)
}

/** 本阶段要搬的：旧→新 */
const moved = new Map()
for (const [from, to] of Object.entries(mapping)) {
  if (to.startsWith(PREFIX)) moved.set(from, to)
}
if (moved.size === 0) {
  console.error('本阶段没有可搬的文件')
  process.exit(2)
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.git') continue
    const p = path.posix.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

function resolveSpecifier(importerRel, spec) {
  if (!spec.startsWith('.')) return null
  const importerDir = path.posix.dirname(importerRel)
  let joined = path.posix.normalize(path.posix.join(importerDir, spec))
  if (joined.endsWith('.js')) joined = joined.slice(0, -3) + '.ts'
  else if (joined.endsWith('.ts')) {
    /* ok */
  } else if (fs.existsSync(path.join(root, joined + '.ts'))) joined += '.ts'
  else if (fs.existsSync(path.join(root, joined, 'index.ts'))) joined = path.posix.join(joined, 'index.ts')
  else return null
  return joined
}

function makeSpecifier(importerRel, targetRel) {
  let rel = path.posix.relative(path.posix.dirname(importerRel), targetRel)
  if (!rel.startsWith('.')) rel = './' + rel
  if (rel.endsWith('.ts')) rel = rel.slice(0, -3) + '.js'
  return rel
}

// ── 1. 搬文件 ────────────────────────────────────────────────────────────
const moveReport = []
for (const [from, to] of moved) {
  const absFrom = path.join(root, from)
  const absTo = path.join(root, to)
  if (!fs.existsSync(absFrom)) {
    moveReport.push({ from, to, status: 'missing-source' })
    continue
  }
  if (dry) {
    moveReport.push({ from, to, status: 'would-move' })
    continue
  }
  fs.mkdirSync(path.dirname(absTo), { recursive: true })
  try {
    execFileSync('git', ['mv', from, to], { cwd: root, stdio: 'pipe' })
    moveReport.push({ from, to, status: 'git-mv' })
  } catch {
    fs.renameSync(absFrom, absTo)
    moveReport.push({ from, to, status: 'fs-move' })
  }
}

// ── 2. 重算 import ───────────────────────────────────────────────────────
// 全量文件清单（搬移后）：src + tests 下现存 .ts
const live = [...walk('src'), ...walk('tests')]
// 需要扫描的「旧身份」清单：已搬的文件用旧路径登记，其余用现路径
const oldToNew = new Map(moved)
const scan = [] // { oldRel, newRel }
for (const p of live) {
  scan.push({ oldRel: p, newRel: p })
}
for (const [from, to] of moved) {
  if (fs.existsSync(path.join(root, to))) {
    // 已搬走的文件在 live 里以新路径出现；把它的旧身份补进来（同一物理文件）
    const i = scan.findIndex((s) => s.newRel === to)
    if (i >= 0) scan[i].oldRel = from
    else scan.push({ oldRel: from, newRel: to })
  }
}

const RE = /(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.[^'"]*)\2/g
const REPORT = { filesChanged: 0, specifiersChanged: 0, unresolvable: [], samples: [] }

for (const { oldRel, newRel } of scan) {
  const abs = path.join(root, newRel)
  if (!fs.existsSync(abs)) continue
  const src = fs.readFileSync(abs, 'utf8')
  let changed = 0
  const out = src.replace(RE, (whole, prefix, quote, spec) => {
    const oldTarget = resolveSpecifier(oldRel, spec)
    if (!oldTarget) return whole
    const newTarget = oldToNew.get(oldTarget) ?? oldTarget
    const next = makeSpecifier(newRel, newTarget)
    if (next === spec) return whole
    changed += 1
    if (REPORT.samples.length < 20) REPORT.samples.push(`${newRel}: ${spec} → ${next}`)
    return `${prefix}${quote}${next}${quote}`
  })
  if (changed > 0) {
    REPORT.filesChanged += 1
    REPORT.specifiersChanged += changed
    if (!dry) fs.writeFileSync(abs, out)
  }
}

console.log(
  JSON.stringify(
    {
      stage,
      dryRun: dry,
      moved: moveReport.length,
      moveFailures: moveReport.filter((m) => m.status !== 'git-mv' && m.status !== 'fs-move' && m.status !== 'would-move'),
      filesScanned: scan.length,
      filesChanged: REPORT.filesChanged,
      specifiersChanged: REPORT.specifiersChanged,
      samples: REPORT.samples,
    },
    null,
    2,
  ),
)
