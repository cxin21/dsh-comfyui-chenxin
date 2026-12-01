/**
 * H3 authoring dialect（TS 移植，逐字符对照 h3_prompt/dialect.py）。
 */
import {
  KEYFRAME_STAGES,
  type Reference,
  type H3Shot,
  type StoryRequest,
  type VideoReference,
  type AudioReference,
  ContractError,
  type H3ShotsInput,
  MIN_DURATION_SECONDS,
  MAX_DURATION_SECONDS,
  MAX_PROMPT_CHARS,
  MAX_SHOT_FORMULA,
} from './h3-shots.js';

/** 对白契约发射的 shot 形状（D-U7）：即 H3Shot——dialogue 对象式携带三布尔由 buildDialogue 消费 */
export type DialogueShot = H3Shot;
import { registerDialect } from '../../../kernel/dialect/registry.js';
import type { DialectContract, DialectLicense } from '../../../kernel/dialect/contract.js';
import { contractGatesH3, auditH3Full, looksLikeMultishotPlan, planToShotsChecked } from '../audit/rules.js';
import { sceneToShotsChecked } from './scenes.js';
import type { AuditGate } from '../../../kernel/types.js';
import { buildH3Budget, h3BudgetToReport, STAGE_QUALITY_CAPS_DIRECTOR } from '../audit/budget.js';
import { resolveKnowledgePath } from '../../../kernel/resources/resolve.js';
import { readFileSync } from 'node:fs';
import { H3_PERSONA, H3_SCHEMA } from '../agents/author/personas.js';
import { H3_RUBRIC } from '../rubric.js';

// detectLanguage 已上移到 kernel（kernel/llm/detect-language.ts）——语言探测与模型无关，
// 留在 h3 方言会让 kernel 反向依赖 h3 pack（§7 方向约束）。此处 re-export 保兼容。
export { detectLanguage } from '../../../kernel/llm/detect-language.js';
import { detectLanguage } from '../../../kernel/llm/detect-language.js';
import { renderShotFrame, renderTransition, renderLighting } from '../../../kernel/store/blueprint-depth.js';
// F3：中文标点也剥（用户输入结尾为中文句号/问号/叹号时，不应输出「推进。。」式双标点）
const END_PUNCT = '.!?…。！？';

export function formatTimestamp(seconds: number): string {
  const totalMs = Math.round(seconds * 1000);
  const minutes = Math.floor(totalMs / 60_000);
  const rem = totalMs % 60_000;
  const secs = Math.floor(rem / 1000);
  const ms = rem % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function formatDurationTwoDecimals(seconds: number): string {
  return seconds.toFixed(2);
}

/** Cut instant per shot; the first shot has none. */
export function shotCutTimes(durationSeconds: number, shotCount: number): (number | null)[] {
  return [null, ...Array.from({ length: shotCount - 1 }, (_, i) => (durationSeconds * (i + 1)) / shotCount)];
}

/**
 * Phase 2（h3-director-depth）：切点投影单点。
 * 全部镜头显式 duration（>0 有限数）→ 按累计求和取切点（真实节奏，禁止均匀切分）；
 * 否则回退官方等分（golden 双跑逐字节兼容）。
 */
export function shotCutTimesFromShots(shots: H3Shot[]): (number | null)[] | null {
  const explicit =
    shots.length > 0 &&
    shots.every((s) => typeof s.duration === 'number' && Number.isFinite(s.duration) && s.duration > 0);
  if (!explicit) return null;
  const cuts: (number | null)[] = [null];
  let acc = 0;
  for (let i = 0; i < shots.length - 1; i++) {
    acc += shots[i].duration as number;
    cuts.push(Math.round(acc * 1000) / 1000);
  }
  return cuts;
}

function trimPunct(text: string): string {
  let t = text.trim();
  while (t.length && END_PUNCT.includes(t[t.length - 1])) {
    t = t.slice(0, -1).trimEnd();
  }
  return t;
}

function subjectLabels(references: Reference[]): Map<string, number> {
  const m = new Map<string, number>();
  let subjectIndex = 0;
  references.forEach((ref) => {
    if (typeof ref.who !== 'string' || ref.who.trim() === '') return;
    subjectIndex += 1;
    m.set(ref.who.trim(), subjectIndex);
  });
  return m;
}

function isWordCharacter(character: string | undefined): boolean {
  if (character === undefined) return false;
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined) return false;
  return (
    (codePoint >= 0x30 && codePoint <= 0x39) ||
    (codePoint >= 0x41 && codePoint <= 0x5a) ||
    (codePoint >= 0x61 && codePoint <= 0x7a) ||
    codePoint === 0x5f ||
    (codePoint >= 0x00c0 && codePoint <= 0x02ff) ||
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1100 && codePoint <= 0x11ff) ||
    (codePoint >= 0x3041 && codePoint <= 0x3096) ||
    (codePoint >= 0x30a1 && codePoint <= 0x30fa) ||
    codePoint === 0x30fc ||
    (codePoint >= 0x3400 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xff10 && codePoint <= 0xff19) ||
    (codePoint >= 0xff21 && codePoint <= 0xff3a) ||
    (codePoint >= 0xff41 && codePoint <= 0xff5a)
  );
}

function applySubjectLabels(text: string, labels: Map<string, number>): string {
  let output = text;
  const subjects = [...labels.entries()].sort(([left], [right]) => right.length - left.length);
  for (const [name, number] of subjects) {
    let index = output.indexOf(name);
    while (index !== -1) {
      const before = index > 0 ? output[index - 1] : undefined;
      const after = output[index + name.length];
      if (!isWordCharacter(before) && !isWordCharacter(after)) {
        const replacement = `<Subject ${number}>`;
        output = output.slice(0, index) + replacement + output.slice(index + name.length);
        index = output.indexOf(name, index + replacement.length);
      } else {
        index = output.indexOf(name, index + name.length);
      }
    }
  }
  return output;
}

/** 官方对白契约 speaker 分配（spec §6.1 / D-U7；源：h3-prompt-writing base-en.txt §4.4）：
 *  含 dialogue 的 shot 按序分配稳定 ID——key = who ?? `__anon_{数组下标}`（无 who 的发声者按出现次序独立编号）；
 *  同 key 跨镜保持同 ID（官方："A speaker keeps the same ID across shots"）。 */
export function collectSpeakerIds(shots: H3Shot[]): Map<string, string> {
  const m = new Map<string, string>();
  let n = 1;
  shots.forEach((s, i) => {
    if (!s.dialogue) return;
    const key = s.who ?? `__anon_${i}`;
    if (!m.has(key)) m.set(key, `S${n++}`);
  });
  return m;
}

export function buildDialogue(
  shot: H3Shot,
  speakerId?: string,
  subjectLabelsMap?: Map<string, number>,
): string {
  const raw = shot.dialogue;
  if (!raw) return '';
  const text = typeof raw === 'string' ? raw : raw.text;
  // 2026-11-26（真实出稿缺陷 A/B #45）：空台词不得发射标签。
  // 旧实现只判 `!raw`——{text:""} 是 truthy 对象，于是产出 `S1（女孩） (S1) says: <d>[English] </d>`：
  // 一个没有任何台词的「说话」指令，H3 会当成 TTS 空串，且污染 shot 的可拍性判定。
  // 无实际文本 = 无对白，直接不发（导演级静默镜必须走 sound/ambient，不能靠空 dialogue 表达）。
  if (typeof text !== 'string' || text.trim() === '') return '';
  const lang = shot.language || (typeof raw === 'object' && raw.language) || detectLanguage(text);
  const id = speakerId ?? 'S1';
  const who = shot.who?.trim();
  const subjectNumber = who ? subjectLabelsMap?.get(who) : undefined;
  const identity = subjectNumber !== undefined
    ? `<Subject ${subjectNumber}> (${id})`
    : who ? `${who} (${id})` : `The speaker (${id})`;
  const flags = typeof raw === 'object' ? raw : undefined;
  const verb = flags?.voiceover ? 'says in an off-screen voiceover:' : 'says:';
  let out = ` ${identity} ${verb} <d>[${lang}] ${text}</d>`;
  if (flags?.truncated) return `${out}<cutoff>`;
  if (flags?.continues_across_cut) out += ' <scenetrans> the dialogue continues across the cut.';
  if (flags?.voiceover) out += ' while their lips remain completely closed.';
  return out;
}

/** Phase 5：导演级可选字段确定性投影（存在才投影；引导词固定，语义由 persona 契约约束） */
function projectDirectorFields(shot: H3Shot, subjectLabelsMap: Map<string, number>): string {
  const project = (value: string) => applySubjectLabels(trimPunct(value.trim()), subjectLabelsMap);
  const parts: string[] = [];
  if (shot.camera?.trim()) parts.push(`The camera responds: ${project(shot.camera)}.`);
  if (shot.action?.trim()) parts.push(`The action plays out: ${project(shot.action)}.`);
  if (shot.micro?.trim()) parts.push(`Micro-performance: ${project(shot.micro)}.`);
  if (shot.carry?.trim()) parts.push(`Carrying over: ${project(shot.carry)}.`);
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

export function buildShotLines(request: StoryRequest, subjectLabelsMap?: Map<string, number>, speakerIds?: Map<string, string>): string[] {
  const labels = subjectLabelsMap ?? new Map<string, number>();
  const times = shotCutTimesFromShots(request.shots) ?? shotCutTimes(request.duration_seconds, request.shots.length);
  const lines: string[] = [];
  request.shots.forEach((shot, i) => {
    const index = i + 1;
    let what = trimPunct(shot.what);
    what = applySubjectLabels(what, labels);
    // 镜头字段化（§2.5）：景别/机位/焦段前缀 + 光线尾缀，全部来自结构化字段的确定性渲染。
    // 三个渲染器在字段缺省时都返回空串，故既有 golden（不带这些字段）逐字节不变。
    const frame = renderShotFrame(shot);
    if (frame !== '') what = `${frame}, ${what}`;
    const light = renderLighting(shot.lighting);
    if (light !== '') what = `${what}, ${light}`;
    let body: string;
    const cut = times[i];
    // transition:'none' = 与上一镜是同一段连续动作，不能写成新切点（§2.5 硬纪律 ②）。
    const holds = renderTransition(shot.transition) === 'no cut';
    if (cut == null) {
      body = `[Shot ${index}] ${what}.`;
    } else if (holds) {
      body = `[Shot ${index}] At ${formatTimestamp(cut)}, the camera remains fixed on ${what}.`;
    } else {
      body = `[Shot ${index}] At ${formatTimestamp(cut)}, the camera cuts to ${what}.`;
    }
    lines.push(
      body +
      projectDirectorFields(shot, labels) +
      buildDialogue(shot, speakerIds?.get(shot.who ?? `__anon_${i}`), labels),
    );
  });
  return lines;
}

function soundscapeOf(shots: H3Shot[]): string {
  const parts = shots.filter((s) => s.ambient && s.ambient.trim()).map((s) => s.ambient!.trim());
  return parts.length ? parts.join('; ') : 'N/A';
}

function musicOf(shots: H3Shot[]): string {
  const parts = shots.filter((s) => s.music && s.music.trim()).map((s) => s.music!.trim());
  return parts.length ? parts.join('; ') : 'N/A';
}

export function buildThreeFieldBody(request: StoryRequest, speakerIds?: Map<string, string>): string {
  const description = buildShotLines(request, undefined, speakerIds).join(' ');
  return [
    `integrated_multimodal_description: ${description}`,
    '',
    `overall_soundscape: ${soundscapeOf(request.shots)}`,
    '',
    `non_diegetic_music: ${musicOf(request.shots)}`,
  ].join('\n');
}

export function alignmentPreamble(stage: string, request: StoryRequest): string {
  if (stage === 'i2va') {
    return 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.';
  }
  if (stage === 'fl2va') {
    const lastShot = request.shots.length;
    const duration = formatDurationTwoDecimals(request.duration_seconds);
    return (
      'How the reference pictures align with the target video — ' +
      `Picture 1 (from Shot 1) aligns with the 0.00-second mark of the ` +
      `target video; Picture 2 (from Shot ${lastShot}) aligns with the ` +
      `${duration}-second mark of the target video.`
    );
  }
  if (stage === 'l2va') {
    const lastShot = request.shots.length;
    const duration = formatDurationTwoDecimals(request.duration_seconds);
    return (
      'How the reference pictures align with the target video — ' +
      `<Picture 1> (from [Shot ${lastShot}]) aligns with the ` +
      `${duration}-second mark of the target video.`
    );
  }
  return '';
}

export function buildKeyframeText(stage: string, request: StoryRequest, speakerIds?: Map<string, string>): string {
  const preamble = alignmentPreamble(stage, request);
  const body = buildThreeFieldBody(request, speakerIds);
  return preamble ? `${preamble}\n\n${body}` : body;
}

export function buildRef2vaText(request: StoryRequest, _depth?: 'quick' | 'director', speakerIds?: Map<string, string>): string {
  const labels = subjectLabels(request.references);
  // Phase 3（h3-director-depth）：ref.description（可选）承载主体设计规范（身份/服装/材质/风格签名）——生命核落位
  const namedSubjects = request.references
    .map((ref, pictureIndex) => ({ ref, pictureIndex: pictureIndex + 1 }))
    .filter(({ ref }) => typeof ref.who === 'string' && ref.who.trim() !== '')
    .map((subject, index) => ({ ...subject, subjectIndex: index + 1 }));
  const subjectDefinitions = namedSubjects
    .map(({ ref, pictureIndex, subjectIndex }) => {
      const who = ref.who!.trim();
      const head = `<Subject ${subjectIndex}> is <Picture ${pictureIndex}> depicting ${who}:`;
      const desc = ref.description?.trim();
      const appearance = desc
        ? (desc.endsWith('.') ? desc : `${desc}.`)
        : 'the visible appearance shown in the source image.';
      return `${head} ${appearance} Preserve the visible appearance exactly as shown in <Picture ${pictureIndex}>.`;
    })
    .join('\n');
  const cast = namedSubjects.map(({ subjectIndex }) => `<Subject ${subjectIndex}>`).join(', ');
  const durationText = String(request.duration_seconds);
  const verb = namedSubjects.length === 1 ? 'appears' : 'appear';
  const summary = namedSubjects.length > 0
    ? `[reference generation] ${cast} ${verb} in a ${durationText}-second, ${request.shots.length}-shot video; sound roles are specified below.`
    : `[reference generation] Create a ${durationText}-second, ${request.shots.length}-shot video; use only the supplied reference roles explicitly described below.`;
  // Official Ref2VA distinguishes reusable Subjects from Pictures used as explicit frame/composition anchors.
  // This request shape does not carry an explicit Picture anchor map, so do not invent one from image presence.
  const retentionAnalysis = namedSubjects
    .map(({ ref, subjectIndex }) => {
      const who = ref.who!.trim();
      const appear = request.shots
        .map((shot, shotIndex) =>
          shot.who?.trim() === who || shot.what.includes(who) ? `[Shot ${shotIndex + 1}]` : null,
        )
        .filter((value): value is string => value != null);
      const prefix = appear.length > 0 ? ` (appears in ${appear.join(', ')})` : '';
      return `<Subject ${subjectIndex}>${prefix}: fully_preserved - Preserve this Subject's identity, clothing, colors, and all described appearance details consistently.`;
    })
    .join('\n');
  const subjectDefinitionsText = subjectDefinitions || 'N/A (no named reusable subjects)';
  const retentionAnalysisText = retentionAnalysis || 'N/A (no explicit subject-retention relationship)';
  const shotLines = buildShotLines(request, labels, speakerIds);
  const mediaLines = [
    ...request.videos.map((video, i) => `<Video ${i + 1}> is the supplied whole-video reference: ${video.label}. Follow only the visual relation explicitly requested by the shot plan; define any reused visible entity separately as a Subject. Its soundtrack is not an Audio reference by itself.`),
    ...request.audios.map((audio, i) => `<Audio ${i + 1}> is a separately supplied audio reference: ${audio.label}. Use it only for the audio signal properties explicitly requested; it does not by itself define non-diegetic music or the overall soundscape.`),
  ];
  const detailed = [...shotLines, ...mediaLines].join(' ');
  return [
    `subject_definitions: ${subjectDefinitionsText}`,
    '',
    `summary: ${summary}`,
    '',
    `retention_analysis: ${retentionAnalysisText}`,
    '',
    `detailed_description: ${detailed}`,
    '',
    `overall_soundscape: ${soundscapeOf(request.shots)}`,
    '',
    `non_diegetic_music: ${musicOf(request.shots)}`,
  ].join('\n');
}

export function buildText(stage: string, request: StoryRequest, depth?: 'quick' | 'director', speakerIdsOverride?: Map<string, string>): string {
  // R2（spec §6.1② DirectingIR 管线）：characters[].id 直接作为 speaker ID 源注入——
  // 逐镜编译作用域内 collectSpeakerIds 只见单镜，跨镜稳定 ID 必须由编排器显式注入覆盖；
  // 缺省（未注入）保持现行 collectSpeakerIds 行为（多镜编译/prompt_compile 路径逐字节不变）。
  const speakerIds = speakerIdsOverride ?? collectSpeakerIds(request.shots);
  if (stage === 't2va') return buildThreeFieldBody(request, speakerIds);
  if (KEYFRAME_STAGES.has(stage)) return buildKeyframeText(stage, request, speakerIds);
  if (stage === 'ref2va') return buildRef2vaText(request, depth, speakerIds);
  throw new Error(`unknown stage: ${JSON.stringify(stage)}`);
}

/* ── Chinese skeleton translation（dialect.py build_text_zh 移植）── */

const FIELD_HEADERS_ZH: Record<string, string> = {
  integrated_multimodal_description: '整合多模态描述',
  overall_soundscape: '整体声音景观',
  non_diegetic_music: '非叙事音乐',
  subject_definitions: '主体定义',
  summary: '摘要',
  retention_analysis: '保持性分析',
  detailed_description: '详细描述',
};

function kindZh(kind: string): string {
  const map: Record<string, string> = { Subject: '主体', Picture: '图片', Video: '视频', Audio: '音频' };
  return map[kind] ?? kind;
}

function skeletonTokenize(text: string): string {
  let out = text;
  out = out.replace(/\[Shot (\d+)\]/g, (_m, n) => `[镜头 ${n}]`);
  out = out.replace(/At (\d{2}:\d{2}\.\d{3}),/g, (_m, ts) => `在 ${ts}，`);
  out = out.replace(/<(Subject|Picture|Video|Audio) (\d+)>/g, (_m, kind, n) => `<${kindZh(kind)} ${n}>`);
  out = out.replace(/\bPicture (\d+)\b/g, (_m, n) => `图片 ${n}`);
  out = out.replace(/\bShot (\d+)\b/g, (_m, n) => `第 ${n} 镜`);
  out = out.replace(/\bN\/A\b/g, '无');
  out = out.replace(/\[reference generation\]/g, '[参考生成]');
  return out;
}

export function buildTextZh(textEn: string): string {
  const outLines: string[] = [];
  for (const line of textEn.split('\n')) {
    const stripped = line.trim();
    if (!stripped) {
      outLines.push('');
      continue;
    }
    const headerMatch = /^([a-z_]+):\s?(.*)$/.exec(stripped);
    if (headerMatch && headerMatch[1] in FIELD_HEADERS_ZH) {
      const field = headerMatch[1];
      const body = headerMatch[2];
      const translated = body ? skeletonTokenize(body) : '';
      outLines.push(`${FIELD_HEADERS_ZH[field]}: ${translated}`.trimEnd());
      continue;
    }
    outLines.push(skeletonTokenize(stripped));
  }
  return outLines.join('\n').trim();
}

/** Phase 4：constraints（可选）追加为最后一个字段（官方外壳内的风格/负向约束段，参照 WenWu hybrid 实践）；内部换行单行化 */
export function withConstraints(text: string, constraints?: string): string {
  const c = constraints?.trim();
  if (!c) return text;
  const singleLine = c.replace(/\r?\n/g, '; ').replace(/\s+/g, ' ').trim();
  return `${text}\n\nconstraints: ${singleLine}`;
}

export function buildTextPair(
  stage: string,
  request: StoryRequest,
  opts?: { depth?: 'quick' | 'director'; constraints?: string; speakerIds?: Map<string, string> },
): { text: string; textZh: string } {
  const textEn = withConstraints(buildText(stage, request, opts?.depth, opts?.speakerIds), opts?.constraints);
  return { text: textEn, textZh: buildTextZh(textEn) };
}

/** 供 T7/E2E 消费（brief 接口）：输入扁平 story → {text, text_zh}（Task 6 键桥接：result 键直接匹配 golden text_zh）
 *  depth：'quick'（缺省）=golden 兼容口径；'director'=启用导演级投影（Phase 3 起：retention 外观镜号等）。
 *  speakerIds（R2，spec §6.1②）：directing 编排器注入的跨镜稳定 speaker ID 覆盖（key=shot.who → value=characters[].id）；
 *  缺省 undefined = 现行 collectSpeakerIds 编译作用域分配（golden 逐字节不变）。 */
function normalizeMediaReferences<T extends VideoReference | AudioReference>(raw: unknown[] | undefined, field: 'videos' | 'audios'): T[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new ContractError(`${field} must be an array`);
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new ContractError(`${field}[${index}] must be an object`);
    const record = entry as Record<string, unknown>;
    if (typeof record.label !== 'string' || !record.label.trim()) throw new ContractError(`${field}[${index}].label must be a non-empty string`);
    if (typeof record.path !== 'string' || !record.path.trim()) throw new ContractError(`${field}[${index}].path must be a non-empty string`);
    if (record.duration_seconds != null && (typeof record.duration_seconds !== 'number' || !Number.isFinite(record.duration_seconds) || record.duration_seconds <= 0)) {
      throw new ContractError(`${field}[${index}].duration_seconds must be a positive number or null`);
    }
    return { label: record.label, path: record.path, duration_seconds: typeof record.duration_seconds === 'number' ? record.duration_seconds : null } as T;
  });
}

export function compileH3(
  input: { duration_seconds: number; shots: H3Shot[]; references?: unknown[]; videos?: unknown[]; audios?: unknown[]; constraints?: string; normalization_gates?: unknown[] },
  opts?: { stage?: string; depth?: 'quick' | 'director'; speakerIds?: Map<string, string> },
): { text: string; text_zh: string } {
  const stage = opts?.stage ?? 't2va';
  if (input.normalization_gates?.some((gate) => !!gate && typeof gate === 'object' && (gate as { severity?: unknown }).severity === 'critical')) {
    // The kernel's normalize contract intentionally cannot return gates. A failed H3 conversion carries
    // its gate on this pack-local input and skips text generation while preserving the audit result.
    return { text: '', text_zh: '' };
  }
  // F2：shot 结构前置校验——非法字段（如把 content 当 what 传）给可读错误，而不是 trimPunct(undefined) 裸崩溃
  if (!Array.isArray(input.shots)) {
    throw new Error('compileH3: shots 需为数组（H3ShotsInput.shots: Shot[]，每镜含 what 文本）');
  }
  input.shots.forEach((shot, i) => {
    const whatVal = shot && typeof shot === 'object' ? (shot as { what?: unknown }).what : undefined;
    if (
      !shot ||
      typeof shot !== 'object' ||
      typeof whatVal !== 'string' ||
      !(whatVal as string).trim()
    ) {
      const keys = shot && typeof shot === 'object' ? Object.keys(shot).join(',') : String(shot);
      // #50（2026-11-26 真实出稿诊断）：区分「字段缺失」与「字段存在但为空串」——
      // 旧文案对 what:"" 报「缺少 what 字段（当前字段: what,...）」自相矛盾，掩盖真因（S3 润色产出空值）。
      const hasWhat = shot && typeof shot === 'object' && 'what' in shot;
      throw new Error(
        hasWhat
          ? `compileH3: 第 ${i + 1} 镜 what 字段为空或非字符串（当前值: ${JSON.stringify(whatVal)}）；S3 润色不得产出空 what——应保留 S2 原文`
          : `compileH3: 第 ${i + 1} 镜缺少 what 字段（当前字段: ${keys || '无'}）；H3 shot 契约键为 what（镜头内容文本），不是 content/what 之类——请参照 prompt_compile 的 shots schema`,
      );
    }
    const dur = (shot as { duration?: unknown }).duration;
    if (dur != null && (typeof dur !== 'number' || !Number.isFinite(dur) || dur <= 0)) {
      throw new Error(
        `compileH3: 第 ${i + 1} 镜 duration 必须为正数秒（got ${JSON.stringify(dur)}）；显式 duration 必须覆盖全部镜头且总和 = duration_seconds`,
      );
    }
  });
  const refs: Reference[] = Array.isArray(input.references)
    ? (input.references as unknown[]).map((r) => {
        const raw = r as Record<string, unknown>;
        return {
          who: raw['who'] != null ? String(raw['who']) : null,
          image: String(raw['image'] ?? ''),
          width: typeof raw['width'] === 'number' ? raw['width'] : null,
          height: typeof raw['height'] === 'number' ? raw['height'] : null,
          ...(raw['description'] != null ? { description: String(raw['description']) } : {}),
        };
      })
    : [];
  const request: StoryRequest = {
    stage,
    duration_seconds: input.duration_seconds,
    shots: input.shots,
    references: refs,
    videos: normalizeMediaReferences<VideoReference>(input.videos, 'videos'),
    audios: normalizeMediaReferences<AudioReference>(input.audios, 'audios'),
  };
  const pair = buildTextPair(stage, request, { depth: opts?.depth, constraints: input.constraints, speakerIds: opts?.speakerIds });
  return { text: pair.text, text_zh: pair.textZh };
}

/* ── Task 5：方言注册（normalize 收敛 inferH3Stage/refs 归一；工具侧副本 Task 6 删）── */

/** refs 归一单点（prompt-author/prompt-compile/prompt-audit 的 toRefs 收敛）：who/image 字符串化 + width/height 仅接受 number（否则 null）；description 透传（Phase 3） */
export function normalizeRefs(raw: unknown[]): Reference[] {
  return raw.map((r) => {
    const x = r as Record<string, unknown>;
    return {
      who: x['who'] != null ? String(x['who']) : null,
      image: String(x['image'] ?? ''),
      width: typeof x['width'] === 'number' ? x['width'] : null,
      height: typeof x['height'] === 'number' ? x['height'] : null,
      ...(x['description'] != null ? { description: String(x['description']) } : {}),
    };
  });
}

/** H3-local input adapter: scenario → shots, MultishotPlan → checked shots, then stage/ref normalization. */
export function normalizeH3Input(
  input: unknown,
  opts: { stage?: string; scenarioId?: string; formFields?: unknown },
): { error?: string; value?: H3ShotsInput; stage?: string; references?: Reference[] } {
  const inputRecord = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  if (inputRecord.slots !== undefined || inputRecord.variant !== undefined) {
    return { error: 'H3 does not support Anima slots/variant input; provide scenario_id or shots instead' };
  }
  const formFields = opts.formFields && typeof opts.formFields === 'object' && !Array.isArray(opts.formFields)
    ? opts.formFields as Record<string, unknown>
    : {};
  const scenarioId = typeof opts.scenarioId === 'string' ? opts.scenarioId.trim() : '';
  let rawShots: unknown = inputRecord.shots;
  let conversionGates: AuditGate[] = [];
  let conversionAdvisories: string[] = [];

  // Preserve legacy precedence: a selected H3 scenario maps its form and references, even if raw shots exist.
  if (scenarioId) {
    const mapped = sceneToShotsChecked(scenarioId, formFields, {
      lang: typeof formFields.output_lang === 'string' ? formFields.output_lang : undefined,
    });
    if (!mapped.shots) return { error: `场景映射不可用: ${scenarioId}` };
    rawShots = mapped.shots;
    conversionGates = mapped.gates;
    conversionAdvisories = mapped.advisories;
  } else if (looksLikeMultishotPlan(rawShots)) {
    const planned = planToShotsChecked(rawShots);
    conversionGates = planned.gates;
    conversionAdvisories = planned.advisories;
    rawShots = planned.shots ?? {
      duration_seconds: 0,
      shots: [],
      normalization_gates: planned.gates,
      normalization_advisories: planned.advisories,
    } satisfies H3ShotsInput;
  }

  const shots = rawShots && typeof rawShots === 'object' && !Array.isArray(rawShots)
    ? rawShots as H3ShotsInput
    : undefined;
  const hasConversionFailure = conversionGates.some((gate) => gate.severity === 'critical');
  if (!shots || (!hasConversionFailure && (!Array.isArray(shots.shots) || shots.shots.length === 0))) {
    return { error: scenarioId ? `场景映射不可用: ${scenarioId}` : '需要 scenario_id 或 shots 输入' };
  }
  const formRefs = Array.isArray(formFields.references) ? formFields.references : [];
  const refs = Array.isArray(shots.references) ? shots.references : [];
  const suppliedRefs = refs.length > 0 ? refs : formRefs;
  const pictureRefs: unknown[] = [];
  const discoveredVideos: unknown[] = [];
  const discoveredAudios: unknown[] = [];
  for (const [index, raw] of suppliedRefs.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      conversionGates.push({ rule: 'reference_shape', target: 'h3', severity: 'critical', detail: `reference[${index}] is not a reference record; no placeholder asset was created`, source: 'packs/h3/dialect' });
      continue;
    }
    const kind = (raw as Record<string, unknown>).kind;
    if (kind == null || kind === 'picture') pictureRefs.push(raw);
    else if (kind === 'video') discoveredVideos.push(raw);
    else if (kind === 'audio') discoveredAudios.push(raw);
    else conversionGates.push({ rule: 'reference_kind', target: 'h3', severity: 'critical', detail: `reference[${index}] has unsupported kind ${JSON.stringify(kind)}; no asset was reclassified`, source: 'packs/h3/dialect' });
  }
  const references = normalizeRefs(pictureRefs);
  // Preserve actual caller records; explicit media fields win over records in the unified references list.
  const videos = Array.isArray(shots.videos) ? shots.videos : Array.isArray(formFields.videos) ? formFields.videos as H3ShotsInput['videos'] : discoveredVideos as H3ShotsInput['videos'];
  const audios = Array.isArray(shots.audios) ? shots.audios : Array.isArray(formFields.audios) ? formFields.audios as H3ShotsInput['audios'] : discoveredAudios as H3ShotsInput['audios'];
  const baseShots: H3ShotsInput = {
    ...shots,
    ...(refs.length > 0 || formRefs.length > 0 ? { references } : {}),
    ...(videos ? { videos } : {}),
    ...(audios ? { audios } : {}),
    ...(conversionGates.length > 0 ? { normalization_gates: conversionGates } : {}),
    ...(conversionAdvisories.length > 0 ? { normalization_advisories: conversionAdvisories } : {}),
  };
  const rawConstraints = shots.constraints ?? formFields.constraints;
  const constraints = typeof rawConstraints === 'string' && rawConstraints.trim() ? rawConstraints.trim() : undefined;
  const mergedShots: H3ShotsInput = constraints ? { ...baseShots, constraints } : baseShots;
  const hasMediaReferences = (videos?.length ?? 0) > 0 || (audios?.length ?? 0) > 0;
  const stage = opts.stage || (references.length > 0 || hasMediaReferences || scenarioId === 'full_reference' ? 'ref2va' : 't2va');
  return { value: mergedShots, stage, references };
}

/**
 * H3 许可证声明：读 assets/knowledge/minimax-h3-prompt/manifest.json 的 license 字段（spec §9）。
 * 读取失败（资产缺失/路径不可用）→ undefined，不阻断注册。
 */
function h3License(): DialectLicense | undefined {
  try {
    const path = resolveKnowledgePath({ skillDir: 'minimax-h3-prompt', asset: 'manifest.json' });
    const raw = JSON.parse(readFileSync(path, 'utf8')) as {
      license?: { id?: string; url?: string; conditions?: string };
    };
    if (!raw.license?.id) return undefined;
    return {
      id: raw.license.id,
      url: raw.license.url ?? '',
      ...(raw.license.conditions ? { territory_restrictions: raw.license.conditions } : {}),
    };
  } catch {
    return undefined;
  }
}

export function registerH3Dialect(): void {
  const contract: DialectContract<H3ShotsInput, { text: string; text_zh: string }> = {
    id: 'h3',
    label: 'MiniMax-H3',
    auditOnlyOk: true,
    normalize: (input, opts) => normalizeH3Input(input, opts),
    compile: (shots, opts) => compileH3(shots, { stage: opts.stage ?? 't2va', depth: opts.depth }),
    audit: (compiled, ctx) => {
      const stage = ctx.stage ?? 't2va';
      const shots = ctx.shots as H3ShotsInput;
      const conversionGates = Array.isArray(shots.normalization_gates) ? shots.normalization_gates as AuditGate[] : [];
      const conversionAssumptions = Array.isArray(shots.normalization_advisories)
        ? shots.normalization_advisories.map((advisory) => `normalization_advisory: ${advisory}`)
        : [];
      if (conversionGates.some((gate) => gate.severity === 'critical')) {
        return { gates: conversionGates, assumptions: conversionAssumptions };
      }
      const mediaStageGates: AuditGate[] = (stage !== 'ref2va' && ((shots.videos?.length ?? 0) > 0 || (shots.audios?.length ?? 0) > 0))
        ? [{ rule: 'media_reference_stage', target: 'h3', severity: 'critical', detail: '视频/音频参考只支持 ref2va；未支持的 stage 不会静默丢弃这些输入', source: 'packs/h3/dialect' }]
        : [];
      const gates = [
        ...conversionGates,
        ...mediaStageGates,
        ...contractGatesH3(stage, shots, ctx.references ?? []),
        ...auditH3Full(
          compiled.text,
          { stage, duration: shots.duration_seconds, shotCount: shots.shots.length },
          ctx.references,
        ),
      ];
      // Phase 3：ref2va 主体声明了但没有任何 shot.who 引用 → assumption（非阻塞，提醒确认参考图是否真的入镜）
      const assumptions: string[] = [...conversionAssumptions];
      if (stage === 'ref2va' && Array.isArray(shots?.shots)) {
        for (const ref of ctx.references ?? []) {
          if (ref.who && !shots.shots.some((s) => s.who === ref.who)) {
            assumptions.push(
              `ref_unused_in_shots: ${ref.who} — subject_definitions/retention 已声明该主体，但没有任何 shot.who 引用它；请确认该参考是否真的入镜`,
            );
          }
        }
      }
      // Phase 4：constraints 超建议上限 → assumption（非阻塞；硬闸门由文本审计的 constraints_block 负责）
      const constraintsText = typeof shots?.constraints === 'string' ? shots.constraints.trim() : '';
      if (constraintsText.length > 600) {
        assumptions.push(
          `constraints_too_long: constraints ${constraintsText.length} 字符 > 建议上限 600（易稀释正文预算）；建议精简为项目确认的风格禁令`,
        );
      }
      return { gates, assumptions };
    },
    budget: (compiled, ctx) =>
      h3BudgetToReport(buildH3Budget(ctx.stage ?? 't2va', compiled.text, ctx.references ?? [], { depth: ctx.depth })),
    targetSlotHint: 't2v.prompt',
    rubric: H3_RUBRIC,
    intent: { persona: H3_PERSONA, schema: H3_SCHEMA },
    // 方言包声明（spec §9，Task 4）：能力/约束/审美/许可证
    capabilities: {
      native_negative: false, // spec §5.2-3 档 2：H3 无 native negative（正向改写 + advisory）
      supports_audio: true, // overall_soundscape / shot.ambient
      supports_dialogue: true, // <d>[语言] 文本</d>
      camera_axes: 3, // 运镜在 what 文本中三维描述（dolly/pan/tracking/orbit/crane/handheld）
      media_targets: ['video'],
      aspect_ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'], // 与现有 ASPECT_COMMON / blueprint ASPECT_RATIOS 一致
      duration_range: [MIN_DURATION_SECONDS, MAX_DURATION_SECONDS],
      max_shots_formula: MAX_SHOT_FORMULA,
      max_prompt_chars: MAX_PROMPT_CHARS,
      budget_quality_cap: Math.max(...Object.values(STAGE_QUALITY_CAPS_DIRECTOR)), // 各 stage 上限的上界（director ref2va=4800；quick 缺省档 2400）
    },
    constraints: {
      // 对 contractGatesH3 的薄封装（不迁移代码，audit 层继续直接引用原函数）
      validate: (input) => {
        const shots = input.shots as H3ShotsInput;
        const conversionGates = Array.isArray(shots.normalization_gates) ? shots.normalization_gates as AuditGate[] : [];
        if (conversionGates.some((gate) => gate.severity === 'critical')) return conversionGates;
        const mediaStageGates: AuditGate[] = (input.stage !== 'ref2va' && ((shots.videos?.length ?? 0) > 0 || (shots.audios?.length ?? 0) > 0))
          ? [{ rule: 'media_reference_stage', target: 'h3', severity: 'critical', detail: '视频/音频参考只支持 ref2va；未支持的 stage 不会静默丢弃这些输入', source: 'packs/h3/dialect' }]
          : [];
        return [...conversionGates, ...mediaStageGates, ...contractGatesH3(input.stage, input.shots, input.refs ?? [])];
      },
    },
    aesthetics: {
      forbidden_words: [], // Phase 2 内容化治理
      few_shot_examples: [],
      style_hints: [], // 风格库 Phase 2
    },
    license: h3License(),
  };
  registerDialect(contract);
}

// 模块级副作用注册：plugin/index.ts import 本模块即完成装配
registerH3Dialect();
