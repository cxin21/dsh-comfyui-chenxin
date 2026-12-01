/**
 * 质量飞轮 §3.2 存储层：generations + feedback 两表（node:sqlite DatabaseSync）。
 *
 * 连接模式对齐 `anima-knowledge/relations.ts`：每次操作 open/close，目录 mkdir -p，
 * 错误向上抛（Task 8 工具层负责转 envelope），零日志。
 *
 * 隐私边界（spec §3.2）：不落图片、不落 API key；input 只存 sha256 digest。
 * 大小与保留：debate_json ≤64KB（裁 minor findings 保 blocker/major，置 truncated:true），
 * final_output ≤256KB；generations 保留 90 天（写入时懒 prune），feedback 永久（孤儿允许）。
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Rating } from '../types.js';

export interface GenerationRow {
  id: string; // gen_<ts>_<rand>（T6 已产）
  created_at: number; // epoch ms
  target: string; // 'anima' | 'h3'
  variant?: string;
  judge_mode: string; // 'off' | 'fast' | 'strict'
  input_digest: string; // sha256 hex，不存原始 input
  final_output: string;
  judge_score?: number;
  judge_verdict?: string; // 'pass' | 'needs_revision'；skipped 不存 verdict
  debate_json?: string;
  repair_rounds?: number;
  /** 二期 spec §11.3：是否经 enrich 扩写（0|1）；旧库行读回缺省 0 */
  enrich: 0 | 1;
  /** Task 14（spec §8）：预检定档的内容分级档位（safe|sensitive|explicit）——注意与 FeedbackRow.rating（1-5 人工评分）同名不同义 */
  rating?: Rating;
  /** 2026-12-01 ③记账保真：出稿终态（completed/failed）——失败稿也落库 */
  status?: string;
  /** auditor（管线内嵌 LLM 审计）终判 verdict；与 judge_verdict（LLM judge 链）是两个独立事实源 */
  auditor_verdict?: string;
  /** 事实列：本次是否真的跑出过 LLM 判决（judge 链或 auditor 任一）——judge_mode 列只是请求档位 */
  judge_executed?: boolean;
}

export interface FeedbackRow {
  generation_id: string;
  rating: number; // 1-5
  tags?: string[]; // 负反馈词表
  notes?: string;
  actual_output_path?: string;
  created_at: number;
}

export const DEBATE_JSON_MAX = 64 * 1024;
// 2026-12-01 ③：32KB 字节截断把 h3 storyboard 断在 ~19K 字符处（CJK 3 字节/字），
// 质量回溯拿不到完整成稿。提到 256KB 字节；工具层 MAX_FEEDBACK_TEXT 同步放宽到 128K 字符。
export const FINAL_OUTPUT_MAX = 256 * 1024;
export const GENERATION_RETENTION_DAYS = 90;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS generations (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    target TEXT NOT NULL,
    variant TEXT,
    judge_mode TEXT NOT NULL,
    input_digest TEXT NOT NULL,
    final_output TEXT NOT NULL,
    judge_score REAL,
    judge_verdict TEXT,
    debate_json TEXT,
    repair_rounds INTEGER,
    enrich INTEGER NOT NULL DEFAULT 0,
    rating TEXT,
    status TEXT,
    auditor_verdict TEXT,
    judge_executed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_generations_created ON generations(created_at);
CREATE TABLE IF NOT EXISTS feedback (
    generation_id TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    tags_json TEXT,
    notes TEXT,
    actual_output_path TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (generation_id, created_at)
);
CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);
`;

/** 旧库兼容（二期 spec §11.3）：enrich 列晚于初版 schema 加入——缺列时 ALTER（旧行 DEFAULT 0）。 */
function ensureEnrichColumn(db: DatabaseSync): void {
  const cols = db.prepare('PRAGMA table_info(generations)').all() as Array<Record<string, unknown>>;
  if (!cols.some((c) => String(c['name']) === 'enrich')) {
    db.exec('ALTER TABLE generations ADD COLUMN enrich INTEGER NOT NULL DEFAULT 0');
  }
}

/** Task 14（spec §8）：rating 列幂等迁移——新库由 SCHEMA 建列，旧库 ALTER 补列（列已存在时 catch 吞掉，幂等）。 */
function ensureRatingColumn(db: DatabaseSync): void {
  try {
    db.exec('ALTER TABLE generations ADD COLUMN rating TEXT');
  } catch {
    // 列已存在（新库或已迁移）——幂等
  }
}

/**
 * 2026-12-01 ③记账保真：status / auditor_verdict / judge_executed 三列幂等迁移。
 * 判决落库 + 失败稿也记账——质量信号从「只记成功的一半」补全为全量事实。
 */
function ensureAuditFactColumns(db: DatabaseSync): void {
  try {
    db.exec('ALTER TABLE generations ADD COLUMN status TEXT');
  } catch {
    // 列已存在——幂等
  }
  try {
    db.exec('ALTER TABLE generations ADD COLUMN auditor_verdict TEXT');
  } catch {
    // 列已存在——幂等
  }
  try {
    db.exec('ALTER TABLE generations ADD COLUMN judge_executed INTEGER NOT NULL DEFAULT 0');
  } catch {
    // 列已存在——幂等
  }
}

/** 读写模式打开（relations.ts openOverlayDb 同款：mkdir -p + 建 schema，调用方负责 close） */
function openDb(dbPath: string): DatabaseSync {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  ensureEnrichColumn(db);
  ensureRatingColumn(db);
  ensureAuditFactColumns(db);
  return db;
}

// ---------- 大小裁剪（写入前） ----------

function truncateUtf8(text: string, maxBytes: number): string {
  // 按字节截断，不劈开多字节字符
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  return buf
    .subarray(0, maxBytes)
    .toString('utf8')
    .replace(/\uFFFD+$/, '');
}

/** debate_json 超长裁剪：保 blocker/major findings 全文，裁 minor，置 truncated:true。
 *  非 JSON / 仍超长 → 硬截断（不静默超限）。 */
export function trimDebateJson(raw: string, max: number = DEBATE_JSON_MAX): string {
  if (Buffer.byteLength(raw, 'utf8') <= max) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && Array.isArray((parsed as { findings?: unknown }).findings)) {
      const obj = parsed as { findings: Array<{ severity?: string }>; truncated?: boolean };
      const keep = obj.findings.filter((f) => f.severity === 'blocker' || f.severity === 'major');
      const trimmed = JSON.stringify({ ...obj, findings: keep, truncated: true });
      return truncateUtf8(trimmed, max);
    }
  } catch {
    // 非 JSON：fall through 硬截断
  }
  return truncateUtf8(raw, max);
}

// ---------- 写入 ----------

export function recordGeneration(dbPath: string, g: GenerationRow): void {
  pruneGenerations(dbPath);
  const db = openDb(dbPath);
  try {
    // 2026-12-01 ③不变式守卫（I6 边界所有权）：judge_executed 在存储边界强制自洽——
    // 行里带着任何判决（judge 链 verdict 或 auditor verdict）时 judge_executed 不得为 0。
    // 推导优先在调用方做（recordGenerationSafe），这里兜底：调用方漏传也不许出现矛盾行。
    const judgeExecuted = g.judge_executed === true || g.auditor_verdict !== undefined || g.judge_verdict !== undefined;
    db.prepare(
      `INSERT INTO generations
       (id, created_at, target, variant, judge_mode, input_digest, final_output,
        judge_score, judge_verdict, debate_json, repair_rounds, enrich, rating,
        status, auditor_verdict, judge_executed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      g.id,
      g.created_at,
      g.target,
      g.variant ?? null,
      g.judge_mode,
      g.input_digest,
      truncateUtf8(g.final_output, FINAL_OUTPUT_MAX),
      g.judge_score ?? null,
      g.judge_verdict ?? null,
      g.debate_json === undefined ? null : trimDebateJson(g.debate_json),
      g.repair_rounds ?? null,
      g.enrich,
      g.rating ?? null,
      g.status ?? null,
      g.auditor_verdict ?? null,
      judgeExecuted ? 1 : 0,
    );
  } finally {
    db.close();
  }
}

export function recordFeedback(
  dbPath: string,
  f: Omit<FeedbackRow, 'created_at'>,
): { ok: true } | { ok: false; code: 'generation_not_found' } {
  pruneGenerations(dbPath);
  const db = openDb(dbPath);
  try {
    const exists = db.prepare('SELECT 1 FROM generations WHERE id = ?').get(f.generation_id);
    if (!exists) return { ok: false, code: 'generation_not_found' };
    db.prepare(
      `INSERT INTO feedback (generation_id, rating, tags_json, notes, actual_output_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      f.generation_id,
      f.rating,
      f.tags === undefined ? null : JSON.stringify(f.tags),
      f.notes ?? null,
      f.actual_output_path ?? null,
      Date.now(),
    );
  } finally {
    db.close();
  }
  return { ok: true };
}

// ---------- 读取 ----------

function rowToGeneration(r: Record<string, unknown>): GenerationRow {
  const g: GenerationRow = {
    id: String(r.id),
    created_at: Number(r.created_at),
    target: String(r.target),
    judge_mode: String(r.judge_mode),
    input_digest: String(r.input_digest),
    final_output: String(r.final_output),
    // enrich 列（spec §11.3）：NULL（异常旧行）兜底 0
    enrich: (r.enrich === null || r.enrich === undefined ? 0 : Number(r.enrich)) as 0 | 1,
  };
  if (r.variant !== null && r.variant !== undefined) g.variant = String(r.variant);
  if (r.judge_score !== null && r.judge_score !== undefined) g.judge_score = Number(r.judge_score);
  if (r.judge_verdict !== null && r.judge_verdict !== undefined) g.judge_verdict = String(r.judge_verdict);
  if (r.debate_json !== null && r.debate_json !== undefined) g.debate_json = String(r.debate_json);
  if (r.repair_rounds !== null && r.repair_rounds !== undefined) g.repair_rounds = Number(r.repair_rounds);
  if (r.rating !== null && r.rating !== undefined) g.rating = String(r.rating) as Rating;
  // 2026-12-01 ③：三事实列读回（旧库行 NULL 兜底 undefined）
  if (r.status !== null && r.status !== undefined) g.status = String(r.status);
  if (r.auditor_verdict !== null && r.auditor_verdict !== undefined) g.auditor_verdict = String(r.auditor_verdict);
  if (r.judge_executed !== null && r.judge_executed !== undefined) g.judge_executed = Number(r.judge_executed) === 1;
  return g;
}

/** 二期 spec §10.4-A16：导出行映射，prompt-feedback 工具层复用（删重复代码） */
export function rowToFeedback(r: Record<string, unknown>): FeedbackRow {
  const f: FeedbackRow = {
    generation_id: String(r.generation_id),
    rating: Number(r.rating),
    created_at: Number(r.created_at),
  };
  if (r.tags_json !== null && r.tags_json !== undefined) f.tags = JSON.parse(String(r.tags_json)) as string[];
  if (r.notes !== null && r.notes !== undefined) f.notes = String(r.notes);
  if (r.actual_output_path !== null && r.actual_output_path !== undefined) {
    f.actual_output_path = String(r.actual_output_path);
  }
  return f;
}

export function getGeneration(dbPath: string, id: string): GenerationRow | undefined {
  const db = openDb(dbPath);
  try {
    const r = db.prepare('SELECT * FROM generations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? rowToGeneration(r) : undefined;
  } finally {
    db.close();
  }
}

/** 只读列出 generations（质量飞轮 §4.2 harness 用，Task 9 授权的最小扩展）。
 *  按 created_at 降序；条件全可选项，limit 缺省 100（<1 返回空）。 */
export function listGenerations(
  dbPath: string,
  q?: { target?: string; judge_verdict?: string; min_repair_rounds?: number; limit?: number },
): GenerationRow[] {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (q?.target !== undefined) {
    clauses.push('target = ?');
    params.push(q.target);
  }
  if (q?.judge_verdict !== undefined) {
    clauses.push('judge_verdict = ?');
    params.push(q.judge_verdict);
  }
  if (q?.min_repair_rounds !== undefined) {
    clauses.push('repair_rounds >= ?');
    params.push(q.min_repair_rounds);
  }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  const limit = q?.limit ?? 100;
  if (limit < 1) return [];
  const db = openDb(dbPath);
  try {
    const rows = db
      .prepare(`SELECT * FROM generations${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToGeneration);
  } finally {
    db.close();
  }
}

export function getFeedback(dbPath: string, generationId: string): FeedbackRow | undefined {
  const db = openDb(dbPath);
  try {
    const r = db
      .prepare('SELECT * FROM feedback WHERE generation_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(generationId) as Record<string, unknown> | undefined;
    return r ? rowToFeedback(r) : undefined;
  } finally {
    db.close();
  }
}

export function listFeedback(
  dbPath: string,
  q?: { target?: string; min_rating?: number; max_rating?: number; limit?: number },
): Array<FeedbackRow & { target: string }> {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (q?.target !== undefined) {
    clauses.push('g.target = ?');
    params.push(q.target);
  }
  if (q?.min_rating !== undefined) {
    clauses.push('f.rating >= ?');
    params.push(q.min_rating);
  }
  if (q?.max_rating !== undefined) {
    clauses.push('f.rating <= ?');
    params.push(q.max_rating);
  }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  const limit = q?.limit ?? 100;
  if (limit < 1) return [];
  const db = openDb(dbPath);
  try {
    const rows = db
      .prepare(
        `SELECT f.generation_id, f.rating, f.tags_json, f.notes, f.actual_output_path, f.created_at, g.target
         FROM feedback f JOIN generations g ON g.id = f.generation_id${where}
         ORDER BY f.created_at DESC, f.rowid DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({ ...rowToFeedback(r), target: String(r.target) }));
  } finally {
    db.close();
  }
}

/** 二期 spec §10.3-A10：评委校准视图 */
export interface FeedbackAlignment {
  /** 有 judge_score 且有人工 rating 的联查行数 */
  pairs: number;
  avgJudge: number;
  avgHuman: number;
  /** 样本 <5 → null；否则标准 Pearson 相关（-1~1，两位小数） */
  pearson: number | null;
}

/** Pearson 相关系数；方差为 0（含样本 <2）→ null。两位小数。 */
function pearson(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return Math.round((sxy / Math.sqrt(sxx * syy)) * 100) / 100;
}

export function statsFeedback(
  dbPath: string,
  target?: string,
): {
  count: number;
  avgRating: number;
  histogram: number[];
  topTags: Array<{ tag: string; n: number }>;
  alignment: FeedbackAlignment;
} {
  const db = openDb(dbPath);
  try {
    const clause = target !== undefined ? ' JOIN generations g ON g.id = f.generation_id WHERE g.target = ?' : '';
    const params: (string | number)[] = target !== undefined ? [target] : [];
    const agg = db
      .prepare(`SELECT COUNT(*) AS count, AVG(f.rating) AS avg FROM feedback f${clause}`)
      .get(...params) as Record<string, unknown>;
    const histRows = db
      .prepare(`SELECT f.rating AS rating, COUNT(*) AS n FROM feedback f${clause} GROUP BY f.rating`)
      .all(...params) as Array<Record<string, unknown>>;
    const tagRows = db
      .prepare(
        `SELECT f.tags_json AS tags_json FROM feedback f${clause.replace('WHERE', 'WHERE f.tags_json IS NOT NULL AND')}`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    // A10 校准视图：judge_score 与人工 rating 配对行（feedback JOIN generations，恒联查）
    const pairWhere = target !== undefined ? ' WHERE g.target = ?' : '';
    const pairParams: (string | number)[] = target !== undefined ? [target] : [];
    const pairRows = db
      .prepare(
        `SELECT g.judge_score AS judge_score, f.rating AS rating
         FROM feedback f JOIN generations g ON g.id = f.generation_id${pairWhere}`,
      )
      .all(...pairParams) as Array<Record<string, unknown>>;
    const paired = pairRows
      .map((r) => ({ judge: r.judge_score, human: Number(r.rating) }))
      .filter((x): x is { judge: number; human: number } => x.judge !== null && x.judge !== undefined)
      .map((x) => ({ judge: Number(x.judge), human: x.human }));
    const alignment: FeedbackAlignment =
      paired.length === 0
        ? { pairs: 0, avgJudge: 0, avgHuman: 0, pearson: null }
        : {
            pairs: paired.length,
            avgJudge: paired.reduce((a, b) => a + b.judge, 0) / paired.length,
            avgHuman: paired.reduce((a, b) => a + b.human, 0) / paired.length,
            pearson:
              paired.length < 5
                ? null
                : pearson(
                    paired.map((x) => x.judge),
                    paired.map((x) => x.human),
                  ),
          };
    return {
      count: Number(agg.count),
      avgRating: agg.avg === null ? 0 : Math.round(Number(agg.avg) * 10) / 10,
      histogram: histRows.reduce<number[]>(
        (h, r) => {
          const rating = Number(r.rating);
          if (rating >= 1 && rating <= 5) h[rating - 1] = Number(r.n);
          return h;
        },
        [0, 0, 0, 0, 0],
      ),
      topTags: countTags(tagRows.map((r) => String(r.tags_json))),
      alignment,
    };
  } finally {
    db.close();
  }
}

/** tags_json 值 → 出现次数降序前 5（并列时按 tag 字典序稳定排序） */
function countTags(tagsJson: string[]): Array<{ tag: string; n: number }> {
  const counts = new Map<string, number>();
  for (const raw of tagsJson) {
    try {
      const tags = JSON.parse(raw) as unknown;
      if (!Array.isArray(tags)) continue;
      for (const t of tags) {
        if (typeof t !== 'string' || !t) continue;
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    } catch {
      // 脏行跳过，不让单行毁掉聚合
    }
  }
  return [...counts.entries()]
    .map(([tag, n]) => ({ tag, n }))
    .sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag))
    .slice(0, 5);
}

// ---------- 保留策略 ----------

/** 删 90 天（默认）前的 generations；feedback 永久保留（孤儿允许，反馈是稀缺数据）。返回删除行数。 */
export function pruneGenerations(dbPath: string, retentionDays: number = GENERATION_RETENTION_DAYS): number {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const db = openDb(dbPath);
  try {
    const cursor = db.prepare('DELETE FROM generations WHERE created_at < ?').run(cutoff);
    return Number(cursor.changes);
  } finally {
    db.close();
  }
}

// ---------- 工具层专用面（§8.2：prompt_feedback 不再裸开库） ----------

/** 宽行：LEFT JOIN 变体，孤儿行可见 + judge_score 联查（prompt_feedback list 用）。 */
export interface FeedbackWideRow {
  generation_id: string;
  rating: number;
  created_at: number;
  tags?: string[];
  notes?: string;
  actual_output_path?: string;
  /** 仅非 orphan 行携带 */
  target?: string;
  /** 仅非 orphan 且 generation 存过 judge_score 时携带 */
  judge_score?: number;
  orphaned: boolean;
}

/**
 * list 的 LEFT JOIN 宽行查询。
 *
 * 与 `listFeedback` 的差别是**保留孤儿行**（generation 已被 prune 但反馈还在）——
 * 孤儿反馈是稀缺数据，list 视图必须让人看得见，否则「反馈去哪了」无从排查。
 */
export function listFeedbackWide(
  dbPath: string,
  q?: { target?: string; min_rating?: number; max_rating?: number; limit?: number },
): FeedbackWideRow[] {
  // 懒 prune 兼当 schema 初始化（openDb 建 SCHEMA；空库返回空列表）
  pruneGenerations(dbPath);
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (q?.target !== undefined) {
    clauses.push('g.target = ?');
    params.push(q.target);
  }
  if (q?.min_rating !== undefined) {
    clauses.push('f.rating >= ?');
    params.push(q.min_rating);
  }
  if (q?.max_rating !== undefined) {
    clauses.push('f.rating <= ?');
    params.push(q.max_rating);
  }
  const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  const limit = q?.limit ?? 100;
  if (limit < 1) return [];
  const db = openDb(dbPath);
  try {
    const rows = db
      .prepare(
        `SELECT f.generation_id, f.rating, f.tags_json, f.notes, f.actual_output_path, f.created_at,
                g.target, g.judge_score
         FROM feedback f LEFT JOIN generations g ON g.id = f.generation_id${where}
         ORDER BY f.created_at DESC, f.rowid DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const base = rowToFeedback(r);
      const row: FeedbackWideRow = {
        generation_id: base.generation_id,
        rating: base.rating,
        created_at: base.created_at,
        orphaned: r.target === null || r.target === undefined,
      };
      if (base.tags !== undefined) row.tags = base.tags;
      if (base.notes !== undefined) row.notes = base.notes;
      if (base.actual_output_path !== undefined) row.actual_output_path = base.actual_output_path;
      if (!row.orphaned) {
        row.target = String(r.target);
        if (r.judge_score !== null && r.judge_score !== undefined) row.judge_score = Number(r.judge_score);
      }
      return row;
    });
  } finally {
    db.close();
  }
}

/** UPSERT 前置：删同 generation_id 的旧行（补评历史不保留）。 */
export function deleteFeedbackRows(dbPath: string, generationId: string): void {
  const db = openDb(dbPath);
  try {
    db.prepare('DELETE FROM feedback WHERE generation_id = ?').run(generationId);
  } finally {
    db.close();
  }
}
