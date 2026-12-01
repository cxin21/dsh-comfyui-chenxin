import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { runTeamPlan, type SpawnResult } from '../../src/kernel/team/coordinator.js';
import { resolveRunBudget } from '../../src/kernel/team/budget.js';
import type { PackTeamPlan } from '../../src/kernel/team/plan.js';

/**
 * kernel/team/coordinator 契约（spec §2.1 / §3.4）：
 * 协调器**不调 LLM**，只取票、起角色、把回包落成产物、用确定性校验判 accept。
 * 四条硬判据：
 * 1) 顺序执行且产物真的落在盘上（回包自述不算数）；
 * 2) 回包内容不合规 → reject，按预算决定重派还是 parked/failed；
 * 3) 可选跳失败只 parked，不拖垮整次出稿；
 * 4) 预算耗尽不再起 hop，并留一条 critical gate。
 */

const budget = resolveRunBudget({ budgetMs: 180_000, reserveMs: 15_000, hopCapMs: 90_000 }, {});
const runDirOf = async (): Promise<string> => mkdtemp(join(tmpdir(), 'pf-team-'));

const plan2: PackTeamPlan = {
  hops: [
    { hop: 1, role: 'author' },
    { hop: 2, role: 'writer' },
  ],
};

describe('runTeamPlan 正常路径', () => {
  it('两跳顺序执行，产物落盘、板面全 accepted', async () => {
    const runDir = await runDirOf();
    const calls: string[] = [];
    const spawnRole = vi.fn(
      async (role: string): Promise<SpawnResult> => {
        calls.push(role);
        return { output: `${role} 的正文`, ms: 1200 };
      },
    );

    const out = await runTeamPlan(
      { spawnRole, runDir, pack: 'anima', budget, clock: () => 1_000_000 },
      plan2,
      'r-happy',
    );

    expect(out.ok).toBe(true);
    expect(calls).toEqual(['author', 'writer']);
    expect(out.wasteMs).toBe(0);
    expect(out.hops.map((h) => h.state)).toEqual(['accepted', 'accepted']);

    const files = await readdir(runDir);
    expect(files).toContain('hop-01-author.md');
    expect(files).toContain('hop-02-writer.md');
    expect(files).toContain('board.md');
    expect(files).toContain('events.jsonl');

    const body = await readFile(join(runDir, 'hop-02-writer.md'), 'utf8');
    expect(body).toContain('writer 的正文');
    expect(body).toContain('## 交付物');
    expect(out.hops[1]?.checksum.startsWith('sha256:')).toBe(true);
  });

  it('上游产物只交给下游（buildTask 收到已 accepted 的正文）', async () => {
    const runDir = await runDirOf();
    const seen: Array<Map<number, string>> = [];
    await runTeamPlan(
      {
        spawnRole: async (role) => ({ output: role, ms: 10 }),
        runDir,
        pack: 'anima',
        budget,
        clock: () => 1_000_000,
        buildTask: (_spec, upstream) => {
          seen.push(new Map(upstream));
          return 'task';
        },
      },
      plan2,
      'r-up',
    );
    expect([...seen[0]?.keys() ?? []]).toEqual([]);
    expect([...seen[1]?.keys() ?? []]).toEqual([1]);
  });
});

describe('runTeamPlan 失败与重试', () => {
  it('正文不合规且不重试余量 → rejected，整次出稿失败', async () => {
    const runDir = await runDirOf();
    const out = await runTeamPlan(
      {
        // 空正文必然过不了校验
        spawnRole: async () => ({ output: '   ', ms: 900 }),
        runDir,
        pack: 'anima',
        budget,
        clock: () => 1_000_000,
      },
      plan2,
      'r-reject',
    );
    expect(out.ok).toBe(false);
    expect(out.hops[0]?.state).toBe('rejected');
    // 第二跳依赖第一跳，第一跳没 accepted → 不再起
    expect(out.hops[1]?.state).toBe('pending');
    expect(out.wasteMs).toBeGreaterThan(0);
  });

  it('maxRounds=2 且快速失败 → 重派一次', async () => {
    const runDir = await runDirOf();
    let n = 0;
    const spawnRole = vi.fn(async (): Promise<SpawnResult> => {
      n += 1;
      return { output: n === 1 ? '' : '第二次的正文', ms: 500 };
    });
    const out = await runTeamPlan(
      { spawnRole, runDir, pack: 'anima', budget, clock: () => 1_000_000 },
      { hops: [{ hop: 1, role: 'writer', maxRounds: 2 }] },
      'r-retry',
    );
    expect(spawnRole).toHaveBeenCalledTimes(2);
    expect(out.hops[0]?.state).toBe('accepted');
    expect(out.hops[0]?.round).toBe(2);
    expect(out.wasteMs).toBe(500);
  });

  it('超时不重试：直接 failed，gate 说明是 timeout', async () => {
    const runDir = await runDirOf();
    const spawnRole = vi.fn(async (): Promise<SpawnResult> => {
      const err = new Error('未在预算内收到结果');
      (err as { kind?: string }).kind = 'timeout';
      throw err;
    });
    const out = await runTeamPlan(
      { spawnRole, runDir, pack: 'anima', budget, clock: () => 1_000_000 },
      { hops: [{ hop: 1, role: 'writer', maxRounds: 3 }] },
      'r-timeout',
    );
    expect(spawnRole).toHaveBeenCalledTimes(1);
    expect(out.ok).toBe(false);
    expect(out.hops[0]?.state).toBe('failed');
    expect(out.gates.map((g) => g.rule)).toContain('team_hop_timeout');
  });

  it('可选跳失败只 parked，不拖垮整次出稿', async () => {
    const runDir = await runDirOf();
    const out = await runTeamPlan(
      {
        spawnRole: async (role) => {
          if (role === 'repairer') throw new Error('起不来');
          return { output: `${role} ok`, ms: 100 };
        },
        runDir,
        pack: 'anima',
        budget,
        clock: () => 1_000_000,
      },
      {
        hops: [
          { hop: 1, role: 'author' },
          { hop: 2, role: 'repairer', optional: true },
        ],
      },
      'r-optional',
    );
    expect(out.ok).toBe(true);
    expect(out.hops[1]?.state).toBe('parked');
    expect(out.gates.find((g) => g.rule.startsWith('team_hop_'))?.severity).toBe('important');
  });

  it('预算耗尽不再起 hop，留 critical gate', async () => {
    const runDir = await runDirOf();
    let t = 0;
    const spawnRole = vi.fn(async () => {
      t += 200_000;
      return { output: 'x', ms: 200_000 };
    });
    const out = await runTeamPlan(
      { spawnRole, runDir, pack: 'anima', budget, clock: () => 1_000_000 + t },
      plan2,
      'r-budget',
    );
    expect(spawnRole).toHaveBeenCalledTimes(1);
    expect(out.ok).toBe(false);
    expect(out.gates.map((g) => g.rule)).toContain('team_budget_exhausted');
  });

  it('跳表非法 → 零 spawn 直接失败', async () => {
    const runDir = await runDirOf();
    const spawnRole = vi.fn(async () => ({ output: 'x', ms: 1 }));
    const out = await runTeamPlan(
      { spawnRole, runDir, pack: 'anima', budget },
      { hops: [] },
      'r-badplan',
    );
    expect(spawnRole).not.toHaveBeenCalled();
    expect(out.ok).toBe(false);
    expect(out.gates.map((g) => g.rule)).toContain('team_plan_invalid');
  });
});
