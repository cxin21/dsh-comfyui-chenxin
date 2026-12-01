import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { computeChecksum, DELIVERY_HEADING, FAILURE_HEADING } from './artifact.js';
import { createHopLog } from './hop-log.js';

let runDir = '';

beforeEach(async () => {
  runDir = await mkdtemp(join(tmpdir(), 'forg-hop-log-'));
});

afterEach(async () => {
  await rm(runDir, { recursive: true, force: true });
});

const make = (clock?: () => number) =>
  createHopLog({ runDir, run: 'run-1', pack: 'anima', ...(clock === undefined ? {} : { clock }) });

describe('createHopLog', () => {
  it('建好目录就先落一张空板，第一跳崩了也留得下痕迹', async () => {
    const log = await make();
    const board = await readFile(log.boardPath, 'utf8');
    expect(board).toContain('# board · anima · run-1');
    expect(board).toContain('| hop | role | round | status | ms | artifact | checksum | note |');
    expect(log.entries).toEqual([]);
  });

  it('record 把正文落成盘上产物，checksum 与 computeChecksum 一致', async () => {
    const log = await make();
    const output = 'a small house, warm light\n';
    const entry = await log.record({ hop: 2, role: 'enrich', output, ms: 12 });

    expect(entry.file).toBe('hop-02-enrich.md');
    expect(entry.checksum).toBe(computeChecksum(output));
    const text = await readFile(join(runDir, entry.file), 'utf8');
    expect(text).toContain(DELIVERY_HEADING);
    expect(text).toContain(`checksum: ${computeChecksum(output)}`);
    expect(text).toContain('hop: 2');
    expect(text).toContain('round: 1');
    expect(text).toContain('status: ok');

    const board = await readFile(log.boardPath, 'utf8');
    expect(board).toContain('| 2 | enrich | 1 | ok | 12 | hop-02-enrich.md |');
  });

  it('同一跳第二次调用落成 -r2 文件，轮次不被覆盖', async () => {
    const log = await make();
    await log.record({ hop: 4, role: 'auditor', output: 'первый', ms: 1 });
    const second = await log.record({ hop: 4, role: 'auditor', round: 2, output: 'второй', ms: 2 });
    expect(second.file).toBe('hop-04-auditor-r2.md');
    expect(second.round).toBe(2);
    const board = await readFile(log.boardPath, 'utf8');
    expect(board).toContain('| 4 | auditor | 1 | ok |');
    expect(board).toContain('| 4 | auditor | 2 | ok |');
  });

  it('fail 留失败原因与 error 状态，checksum 留空', async () => {
    const log = await make();
    const entry = await log.fail({ hop: 3, role: 'writer', reason: 'llm timeout', ms: 900 });
    expect(entry.status).toBe('error');
    expect(entry.checksum).toBe('');
    const text = await readFile(join(runDir, entry.file), 'utf8');
    expect(text).toContain(FAILURE_HEADING);
    expect(text).toContain('llm timeout');
    expect(text).toContain('status: error');
    const board = await readFile(log.boardPath, 'utf8');
    expect(board).toContain('| 3 | writer | 1 | error | 900 | hop-03-writer.md |  |');
  });

  it('每次跳都进 events.jsonl，正文与下游文件按跳号排序', async () => {
    const log = await make(() => Date.parse('2026-12-01T00:00:00.000Z'));
    await log.record({ hop: 2, role: 'enrich', output: 'b', ms: 1 });
    await log.record({ hop: 3, role: 'writer', output: 'c', ms: 1 });
    const writerText = await readFile(join(runDir, 'hop-03-writer.md'), 'utf8');
    expect(writerText).toContain('upstream: hop-02-enrich.md');

    const raw = await readFile(join(runDir, 'events.jsonl'), 'utf8');
    const lines = raw.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.hop).toBe(2);
    expect(lines[1]?.at).toBe('2026-12-01T00:00:00.000Z');
  });
});
