/**
 * 产物契约（spec 2026-12-01-agent-team-rewrite-design §3.2–§3.4）。
 *
 * 一次出稿的每个 hop 都在盘上留一份 md：front matter 是机器字段，正文两段
 * （`## 交付物` + `## 推导`）。**front matter 与 checksum 由宿主算，成员只交正文**——
 * 成员算不出可信 checksum，也不该被授予写路径，它的 `status` 自述更是不可采信。
 */

import { createHash } from 'node:crypto';

import type { PackGate } from '../pack/types.js';

export const ARTIFACT_SCHEMA = 'prompt-forge/artifact@1';
export const DELIVERY_HEADING = '## 交付物';
export const REASON_HEADING = '## 推导';
export const FAILURE_HEADING = '## 失败原因';

/** 各 pack 的交付物长度上限（字符）。超限即 rejected，不放宽。 */
export const MAX_DELIVERY_CHARS: Readonly<Record<string, number>> = {
  anima: 8192,
  h3: 32768,
  krea2: 4096,
};
export const DEFAULT_MAX_DELIVERY_CHARS = 32768;

export type ArtifactStatus = 'ok' | 'error';

export interface ArtifactMeta {
  readonly schema: string;
  readonly run: string;
  readonly pack: string;
  readonly hop: number;
  readonly role: string;
  readonly round: number;
  readonly status: ArtifactStatus;
  readonly produced_at: string;
  readonly checksum: string;
  readonly bytes: number;
  readonly upstream: readonly string[];
}

export interface ArtifactParts {
  readonly delivery: string;
  readonly derivation?: string;
  readonly failure?: string;
}

const META_KEYS = [
  'schema',
  'run',
  'pack',
  'hop',
  'role',
  'round',
  'status',
  'produced_at',
  'checksum',
  'bytes',
  'upstream',
] as const;

/** 校验和只盖交付物段：行尾归一 + 去行尾空白 + 去尾部空行，再 sha256。 */
export function computeChecksum(delivery: string): string {
  const normalized = delivery
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
  return 'sha256:' + createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function encodeList(values: readonly string[]): string {
  return values.length === 0 ? '' : values.join(',');
}

function decodeList(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === '') return [];
  return trimmed.split(',').map((v) => v.trim()).filter((v) => v !== '');
}

/** 由宿主组装完整 md 文本（含 front matter 与两段正文）。 */
export function buildArtifact(
  meta: Omit<ArtifactMeta, 'schema' | 'checksum' | 'bytes'>,
  parts: ArtifactParts,
): string {
  const body = parts.delivery.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const checksum = computeChecksum(body);
  const bytes = Buffer.byteLength(body, 'utf8');
  const front: string[] = [
    '---',
    `schema: ${ARTIFACT_SCHEMA}`,
    `run: ${meta.run}`,
    `pack: ${meta.pack}`,
    `hop: ${meta.hop}`,
    `role: ${meta.role}`,
    `round: ${meta.round}`,
    `status: ${meta.status}`,
    `produced_at: ${meta.produced_at}`,
    `checksum: ${checksum}`,
    `bytes: ${bytes}`,
    `upstream: ${encodeList(meta.upstream)}`,
    '---',
  ];
  const sections: string[] = [front.join('\n'), DELIVERY_HEADING, body.trim()];
  if (meta.status === 'error') {
    sections.push(FAILURE_HEADING, (parts.failure ?? '（未提供失败原因）').trim());
  }
  const derivation = parts.derivation?.trim();
  if (derivation !== undefined && derivation !== '') {
    sections.push(REASON_HEADING, derivation);
  }
  return sections.join('\n\n') + '\n';
}

export type ParseResult =
  | { readonly ok: true; readonly meta: ArtifactMeta; readonly parts: ArtifactParts }
  | { readonly ok: false; readonly error: string };

/** 切出某个二级标题下的正文（到下一个二级标题或文末）。 */
function section(body: string, heading: string): string | undefined {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return undefined;
  const rest: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (line.startsWith('## ')) break;
    rest.push(line);
  }
  return rest.join('\n').trim();
}

export function parseArtifact(text: string): ParseResult {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { ok: false, error: 'front matter 缺失：产物必须以 `---` 开头' };
  }
  const end = normalized.indexOf('\n---\n', 3);
  if (end === -1) {
    return { ok: false, error: 'front matter 未闭合：找不到结束的 `---` 行' };
  }
  const frontRaw = normalized.slice(4, end);
  const body = normalized.slice(end + 5);
  const fields = new Map<string, string>();
  for (const line of frontRaw.split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    fields.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  const missing = META_KEYS.filter((key) => !fields.has(key));
  if (missing.length > 0) {
    return { ok: false, error: `front matter 缺字段：${missing.join(', ')}` };
  }
  const status = fields.get('status');
  if (status !== 'ok' && status !== 'error') {
    return { ok: false, error: `status 非法：${String(status)}` };
  }
  const hop = Number(fields.get('hop'));
  const round = Number(fields.get('round'));
  const bytes = Number(fields.get('bytes'));
  if (!Number.isInteger(hop) || !Number.isInteger(round) || !Number.isInteger(bytes)) {
    return { ok: false, error: 'hop / round / bytes 必须是整数' };
  }
  const meta: ArtifactMeta = {
    schema: fields.get('schema') as string,
    run: fields.get('run') as string,
    pack: fields.get('pack') as string,
    hop,
    role: fields.get('role') as string,
    round,
    status,
    produced_at: fields.get('produced_at') as string,
    checksum: fields.get('checksum') as string,
    bytes,
    upstream: decodeList(fields.get('upstream') as string),
  };
  const delivery = section(body, DELIVERY_HEADING);
  if (delivery === undefined) {
    return { ok: false, error: `产物缺 ${DELIVERY_HEADING} 段` };
  }
  return {
    ok: true,
    meta,
    parts: {
      delivery,
      derivation: section(body, REASON_HEADING),
      failure: section(body, FAILURE_HEADING),
    },
  };
}

export interface ArtifactExpectation {
  readonly run: string;
  readonly pack: string;
  readonly hop: number;
  readonly role: string;
  readonly round: number;
  /** 追加断言（pack 专属），返回的每条 gate 都会并入结果。 */
  readonly extra?: (parts: ArtifactParts) => readonly PackGate[];
}

function gate(rule: string, detail: string): PackGate {
  return { rule, severity: 'critical', detail, source: 'team.artifact' };
}

/**
 * 七条校验（§3.4）。`text` 为 null 表示文件不存在——调用方负责读盘。
 * 任一 gate 返回即拒绝该 hop，不重洗、不猜。
 */
export function validateArtifact(text: string | null, expect: ArtifactExpectation): PackGate[] {
  const gates: PackGate[] = [];
  if (text === null) {
    gates.push(gate('artifact_missing', `产物文件不存在（hop ${expect.hop} / ${expect.role}）`));
    return gates;
  }
  const parsed = parseArtifact(text);
  if (!parsed.ok) {
    gates.push(gate('artifact_unparsable', parsed.error));
    return gates;
  }
  const { meta, parts } = parsed;
  if (meta.schema !== ARTIFACT_SCHEMA) {
    gates.push(gate('artifact_schema', `schema 应为 ${ARTIFACT_SCHEMA}，实为 ${meta.schema}`));
  }
  if (meta.run !== expect.run) {
    gates.push(gate('artifact_run', `run 不匹配：${meta.run} ≠ ${expect.run}`));
  }
  if (meta.pack !== expect.pack) {
    gates.push(gate('artifact_pack', `pack 不匹配：${meta.pack} ≠ ${expect.pack}`));
  }
  if (meta.hop !== expect.hop) {
    gates.push(gate('artifact_hop', `hop 不匹配：${meta.hop} ≠ ${expect.hop}`));
  }
  if (meta.role !== expect.role) {
    gates.push(gate('artifact_role', `role 不匹配：${meta.role} ≠ ${expect.role}`));
  }
  if (meta.round !== expect.round) {
    gates.push(gate('artifact_round', `round 不匹配：${meta.round} ≠ ${expect.round}`));
  }
  if (meta.status !== 'ok') {
    gates.push(
      gate('artifact_status', `该 hop 自报失败：${parts.failure ?? '（未提供失败原因）'}`),
    );
  }
  const recomputed = computeChecksum(parts.delivery);
  if (recomputed !== meta.checksum) {
    gates.push(gate('artifact_checksum', `checksum 不符：${meta.checksum} → ${recomputed}`));
  }
  const declaredBytes = Buffer.byteLength(parts.delivery, 'utf8');
  if (declaredBytes !== meta.bytes) {
    gates.push(gate('artifact_bytes', `bytes 不符：${meta.bytes} → ${declaredBytes}`));
  }
  const delivery = parts.delivery.trim();
  if (delivery === '') {
    gates.push(gate('artifact_empty', '交付物段为空'));
  } else {
    const cap = MAX_DELIVERY_CHARS[expect.pack] ?? DEFAULT_MAX_DELIVERY_CHARS;
    if (delivery.length > cap) {
      gates.push(
        gate('artifact_too_long', `交付物 ${delivery.length} 字符，超过 ${expect.pack} 上限 ${cap}`),
      );
    }
  }
  if (expect.extra) {
    for (const extraGate of expect.extra(parts)) gates.push(extraGate);
  }
  return gates;
}
