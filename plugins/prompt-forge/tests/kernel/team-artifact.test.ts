import { describe, expect, it } from 'vitest';

import {
  ARTIFACT_SCHEMA,
  buildArtifact,
  computeChecksum,
  parseArtifact,
  validateArtifact,
  type ArtifactExpectation,
} from '../../src/kernel/team/artifact.js';

/**
 * kernel/team/artifact 契约：
 * 机器字段与 checksum **由宿主算**，成员只交正文——所以「产物是否被改过 / 是否完整」
 * 由复算回答，任何人（含成员自己）改一个字节都会露馅。
 */

const meta = {
  run: 'r-20261201-1600-abcd',
  pack: 'krea2',
  hop: 1,
  role: 'writer',
  round: 1,
  status: 'ok' as const,
  produced_at: '2026-12-01T16:00:00.000Z',
  upstream: [] as string[],
};

const expect_: ArtifactExpectation = { run: meta.run, pack: 'krea2', hop: 1, role: 'writer', round: 1 };

describe('computeChecksum', () => {
  it('同一正文恒得同一校验和，前缀固定', () => {
    expect(computeChecksum('hello\nworld')).toBe(computeChecksum('hello\nworld'));
    expect(computeChecksum('hello\nworld').startsWith('sha256:')).toBe(true);
  });

  it('CRLF 与 LF 等价、行尾空白与尾部空行不计入', () => {
    expect(computeChecksum('a\r\nb\r\n')).toBe(computeChecksum('a\nb'));
    expect(computeChecksum('a  \nb\t\n\n')).toBe(computeChecksum('a\nb'));
  });

  it('正文任何实质改动都会改校验和', () => {
    expect(computeChecksum('a\nb')).not.toBe(computeChecksum('a\nc'));
  });
});

describe('buildArtifact', () => {
  it('写全 front matter 与两段式正文', () => {
    const text = buildArtifact(meta, { delivery: 'the prompt body', derivation: '怎么来的' });
    expect(text).toContain(`schema: ${ARTIFACT_SCHEMA}`);
    expect(text).toContain('pack: krea2');
    expect(text).toContain('hop: 1');
    expect(text).toContain('role: writer');
    expect(text).toContain('## 交付物');
    expect(text).toContain('## 推导');
    expect(text).toContain(computeChecksum('the prompt body'));
  });

  it('status=error 时带失败原因段', () => {
    const text = buildArtifact({ ...meta, status: 'error' }, { delivery: '', failure: 'timeout' });
    expect(text).toContain('## 失败原因');
    expect(text).toContain('timeout');
  });

  it('bytes 是交付物字节数', () => {
    const text = buildArtifact(meta, { delivery: 'abc' });
    expect(text).toContain('bytes: 3');
  });
});

describe('parseArtifact', () => {
  it('能读回自建产物', () => {
    const text = buildArtifact(meta, { delivery: 'body text', derivation: 'why' });
    const parsed = parseArtifact(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.meta.role).toBe('writer');
    expect(parsed.parts.delivery.trim()).toBe('body text');
  });

  it('没有 front matter 的纯文本判不可解析', () => {
    expect(parseArtifact('just a prompt').ok).toBe(false);
  });
});

describe('validateArtifact', () => {
  it('合法产物零 gate', () => {
    const text = buildArtifact(meta, { delivery: 'the prompt body' });
    expect(validateArtifact(text, expect_)).toEqual([]);
  });

  it('缺席产物 → 一条 critical', () => {
    const gates = validateArtifact(null, expect_);
    expect(gates).toHaveLength(1);
    expect(gates[0]?.rule).toBe('artifact_missing');
    expect(gates[0]?.severity).toBe('critical');
  });

  it('正文被改一个字节 → checksum 对不上', () => {
    const text = buildArtifact(meta, { delivery: 'the prompt body' }).replace(
      'the prompt body',
      'the prompt body!',
    );
    expect(validateArtifact(text, expect_).map((g) => g.rule)).toContain('artifact_checksum');
  });

  it('交付物为空 → 拒绝', () => {
    const text = buildArtifact(meta, { delivery: '' });
    expect(validateArtifact(text, expect_).map((g) => g.rule)).toContain('artifact_empty');
  });

  it('超长 → 拒绝（按 pack 上限）', () => {
    const text = buildArtifact({ ...meta, pack: 'krea2' }, { delivery: 'x'.repeat(5000) });
    expect(validateArtifact(text, expect_).map((g) => g.rule)).toContain('artifact_too_long');
  });

  it('pack/hop 与票不一致 → 各报一条', () => {
    const text = buildArtifact(meta, { delivery: 'body' });
    const rules = validateArtifact(text, { ...expect_, pack: 'anima', hop: 2 }).map((g) => g.rule);
    expect(rules).toContain('artifact_pack');
    expect(rules).toContain('artifact_hop');
  });

  it('status=error 的产物不被接受', () => {
    const text = buildArtifact({ ...meta, status: 'error' }, { delivery: '', failure: 'boom' });
    expect(validateArtifact(text, expect_).map((g) => g.rule)).toContain('artifact_status');
  });

  it('pack 专属断言可以追加 gate', () => {
    const text = buildArtifact(meta, { delivery: 'body' });
    const gates = validateArtifact(text, {
      ...expect_,
      extra: () => [{ rule: 'krea_control_inline', severity: 'critical', detail: 'x', source: 'krea2' }],
    });
    expect(gates.map((g) => g.rule)).toContain('krea_control_inline');
  });
});
