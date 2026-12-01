/**
 * 注册表 + pack 形状 + 架构扩展约束的机械判据。
 *
 * 注册表验收覆盖 ready 与 pending pack 的声明与消费边界。
 */
import { describe, it, expect } from 'vitest';
import { PACKS, getPack, listReadyPacks } from '../../src/plugin/registry.js';
import animaPack, { animaTeam } from '../../src/packs/anima/pack.js';
import h3Pack, { h3Team } from '../../src/packs/h3/pack.js';
import krea2Pack from '../../src/packs/krea2/pack.js';

describe('plugin registry (P0 seam)', () => {
  it('registers anima, h3 and Krea 2 as ready packs', () => {
    expect(PACKS.map((p) => p.id)).toEqual(['anima', 'h3', 'krea2']);
    expect(listReadyPacks()).toEqual(['anima', 'h3', 'krea2']);
    expect(PACKS.filter((p) => p.status === 'ready').map((p) => p.id)).toEqual(['anima', 'h3', 'krea2']);
  });

  it('getPack 按 id 命中，未知 id 返回 undefined', () => {
    expect(getPack('anima')).toBe(animaPack);
    expect(getPack('h3')).toBe(h3Pack);
    expect(getPack('krea2')).toBe(krea2Pack);
    expect(getPack('flux')).toBeUndefined();
    expect(getPack('midjourney')).toBeUndefined();
    expect(getPack('sd')).toBeUndefined();
  });

  it('每个 ready pack 暴露 dialect / agents / run，且 dialect.id 与 pack.id 一致', () => {
    for (const p of PACKS.filter((x) => x.status === 'ready')) {
      expect(p.dialect).toBeDefined();
      expect(typeof p.run).toBe('function');
      expect(p.agents.roles).toBeDefined();
      expect(p.dialect.id).toBe(p.id);
    }
  });

});

describe('agent teams (P0 基线角色，含显式 Captain 扩展)', () => {
  it('anima 5 个核心角色和显式 Captain 角色齐全', () => {
    expect(Object.keys(animaTeam.roles).sort()).toEqual(
      ['author', 'auditor', 'captain', 'enrich', 'repairer', 'writer'].sort(),
    );
  });

  it('h3 5 角色齐全', () => {
    expect(Object.keys(h3Team.roles).sort()).toEqual(
      ['beat-director', 'continuity-auditor', 'repairer', 'script-analyst', 'writer'].sort(),
    );
  });

  it('每个角色 persona 非空、blocks 可调用、rules 非空', () => {
    for (const p of PACKS) {
      for (const [id, role] of Object.entries(p.agents.roles)) {
        expect(role.persona.length, `${p.id}/${id} persona`).toBeGreaterThan(0);
        expect(role.rules.length, `${p.id}/${id} rules`).toBeGreaterThan(0);
        const blocks = role.blocks({ input: 'x', data: {}, options: {} });
        expect(Array.isArray(blocks), `${p.id}/${id} blocks`).toBe(true);
      }
    }
  });

  it('裁定二：h3 全角色不授予 catalog_search（deny）', () => {
    for (const role of Object.values(h3Team.roles)) {
      const tools = role.tools ?? [];
      expect(tools.some((t) => t.tool === 'catalog_search')).toBe(false);
    }
  });
});

describe('架构硬约束（可机械验证部分）', () => {
  it('kernel/ 源码不含按目标分支的 if/switch', async () => {
    // 用 node:fs 读源码做字符串判据，避免引入新依赖。
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk('src/kernel');
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/target\s*===\s*['"]/);
      expect(src, f).not.toMatch(/switch\s*\(\s*\w*\.?id\s*\)/);
      expect(src, f).not.toMatch(/packs\/(anima|h3|sd)/);
    }
  });

  it('packs 之间不横向依赖', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const collect = (dir: string): string[] => {
      const out: string[] = [];
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) out.push(...collect(p));
        else if (p.endsWith('.ts')) out.push(p);
      }
      return out;
    };
    const packIds = ['anima', 'h3', 'krea2'];
    for (const id of packIds) {
      for (const f of collect(`src/packs/${id}`)) {
        const src = readFileSync(f, 'utf8');
        for (const other of packIds.filter((x) => x !== id)) {
          expect(src, f).not.toMatch(new RegExp(`packs/${other}`));
        }
      }
    }
  });
});
