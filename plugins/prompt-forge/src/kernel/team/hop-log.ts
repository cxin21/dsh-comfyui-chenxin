/**
 * 跳记录器：给「控制流仍由 pack 自己写」的 pack 用（anima 的 audit↔repair 是真循环，
 * 直链的 runTeamPlan 表达不了「修完再审」，所以它不接管驱动，只接管取证）。
 *
 * 这里只做一件事：把每一次 LLM 跳的正文落成盘上的 md（front matter 由宿主算，成员交的是正文），
 * 并把这次跳追加进 events.jsonl、刷新 board.md。于是「做完了没」不再靠内存里的字符串自证，
 * 而是靠盘上那份带校验和的产物回答——与 runTeamPlan 走的是同一份 artifact 契约。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildArtifact } from './artifact.js';
import { appendEvent, boardPath, type HopEvent } from './board.js';

export interface HopLogEntry {
  readonly hop: number;
  readonly role: string;
  readonly round: number;
  readonly status: 'ok' | 'error';
  readonly ms: number;
  readonly file: string;
  readonly checksum: string;
  readonly note?: string;
}

export interface HopLogRecordInput {
  readonly hop: number;
  readonly role: string;
  readonly output: string;
  readonly ms: number;
  readonly round?: number;
  readonly note?: string;
}

export interface HopLogFailInput {
  readonly hop: number;
  readonly role: string;
  readonly reason: string;
  readonly ms: number;
  readonly round?: number;
}

export interface HopLogger {
  readonly runDir: string;
  readonly boardPath: string;
  readonly entries: readonly HopLogEntry[];
  record(input: HopLogRecordInput): Promise<HopLogEntry>;
  fail(input: HopLogFailInput): Promise<HopLogEntry>;
}

export interface HopLogOptions {
  readonly runDir: string;
  readonly run: string;
  readonly pack: string;
  readonly clock?: () => number;
}

const FILE_NAME = (hop: number, role: string, round: number): string => {
  const base = `hop-${String(hop).padStart(2, '0')}-${role}`;
  return round > 1 ? `${base}-r${round}.md` : `${base}.md`;
};

function renderBoard(run: string, pack: string, entries: readonly HopLogEntry[]): string {
  const lines = [
    `# board · ${pack} · ${run}`,
    '',
    '| hop | role | round | status | ms | artifact | checksum | note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const entry of entries) {
    const short = entry.checksum.replace(/^sha256:/, '').slice(0, 12);
    lines.push(
      `| ${entry.hop} | ${entry.role} | ${entry.round} | ${entry.status} | ${entry.ms} | ${entry.file} | ${short} | ${entry.note ?? '-'} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * 建一个记录器。目录不存在就建，board.md 立刻写出空表——这样即使第一次跳就崩，
 * 盘上也留得下「起过、但没产物」的痕迹。
 */
export async function createHopLog(options: HopLogOptions): Promise<HopLogger> {
  const { runDir, run, pack } = options;
  const clock = options.clock ?? Date.now;
  const entries: HopLogEntry[] = [];
  const board = boardPath(runDir);
  await mkdir(runDir, { recursive: true });
  const flushBoard = async (): Promise<void> => {
    await writeFile(board, renderBoard(run, pack, entries), 'utf8');
  };
  await flushBoard();

  const push = async (entry: HopLogEntry, event: HopEvent & { role?: string; round?: number }): Promise<HopLogEntry> => {
    entries.push(entry);
    await appendEvent(runDir, { ...event, at: new Date(clock()).toISOString() });
    await flushBoard();
    return entry;
  };

  return {
    runDir,
    boardPath: board,
    get entries(): readonly HopLogEntry[] {
      return entries;
    },
    async record(input: HopLogRecordInput): Promise<HopLogEntry> {
      const round = input.round ?? 1;
      const file = FILE_NAME(input.hop, input.role, round);
      const text = buildArtifact(
        {
          run,
          pack,
          hop: input.hop,
          role: input.role,
          round,
          status: 'ok',
          produced_at: new Date(clock()).toISOString(),
          upstream: entries.filter((e) => e.hop < input.hop).map((e) => e.file),
        },
        { delivery: input.output },
      );
      await writeFile(join(runDir, file), text, 'utf8');
      const checksum = /checksum: (sha256:[a-f0-9]{64})/.exec(text)?.[1] ?? '';
      const entry: HopLogEntry = {
        hop: input.hop,
        role: input.role,
        round,
        status: 'ok',
        ms: input.ms,
        file,
        checksum,
        ...(input.note === undefined ? {} : { note: input.note }),
      };
      return push(entry, { hop: input.hop, role: input.role, round, to: 'produced', ms: input.ms, artifact: file });
    },
    async fail(input: HopLogFailInput): Promise<HopLogEntry> {
      const round = input.round ?? 1;
      const file = FILE_NAME(input.hop, input.role, round);
      const text = buildArtifact(
        {
          run,
          pack,
          hop: input.hop,
          role: input.role,
          round,
          status: 'error',
          produced_at: new Date(clock()).toISOString(),
          upstream: entries.filter((e) => e.hop < input.hop).map((e) => e.file),
        },
        { delivery: '', failure: input.reason },
      );
      await writeFile(join(runDir, file), text, 'utf8');
      const entry: HopLogEntry = {
        hop: input.hop,
        role: input.role,
        round,
        status: 'error',
        ms: input.ms,
        file,
        checksum: '',
        note: input.reason.slice(0, 160),
      };
      return push(entry, { hop: input.hop, role: input.role, round, to: 'failed', ms: input.ms, artifact: file });
    },
  };
}
