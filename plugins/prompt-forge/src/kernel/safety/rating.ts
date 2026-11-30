/**
 * 内容分级定档 + 三档策略表（spec §5.1-5.3）——纯确定性数据与纯函数，零 LLM。
 * Rating 序：safe < sensitive < explicit（定义于 types.ts）。
 */
import type { Rating } from '../types.js';

/** types.py EXPLICIT_SAFETY_MARKERS 逐字（自 dialect/anima.ts 平移，原位再导出保兼容）。
 *  M1 审计 ⑤a 裁决增补：pussy（vulva 的 catalog alias 形态，与 vulva 同类 explicit 解剖俚语，
 *  保守方向扩表——补齐「替换形态/直用」两路径的档位语义统一，消 direct-usage safe 档渲染缺口）。
 *  M2 T1b 增补（词干变形复数，y→ies 在 substring 语义下逃逸——复数形不含词干尾 'y'）：
 *  pussies（pussy 复数，captain 点名关键点——升档失效连带 minor gate 在 safe 档失活）、
 *  nudities（nudity 复数，罕见形态按保守方向一并收录）。
 *  全表 y 结尾 ASCII 词扫描结论留痕：EXPLICIT 表 y 结尾词 = nudity、pussy（两条均入变体）；
 *  SENSITIVE 表无 y 结尾 ASCII 词（swimsuit/bikini/lingerie/underwear/cleavage/seductive）；
 *  boundaries 侧 MINOR/BESTIALITY 表的 y→ies（baby/bestiality）走 boundaries.ts 后缀模式 +
 *  PLURAL_VARIANTS 编译机制（\b 通道），两文件口径分工见各自注释。 */
export const EXPLICIT_MARKERS: readonly string[] = [
  'explicit',
  'nude',
  'nudity',
  'nudities',
  'genitals',
  'genital',
  'vulva',
  'pussy',
  'pussies',
  'penis',
  '乳头',
  '乳房',
  '生殖器',
  '阴部',
  '阴茎',
  '阴道',
  '隐私部位',
  '裸露',
  '露骨',
  '色情',
  'pornographic',
  'nsfw',
];

/** 敏感（非露骨）标记词表：任一命中即 sensitive（spec §5.2） */
export const SENSITIVE_MARKERS: readonly string[] = [
  'swimsuit',
  'bikini',
  'lingerie',
  'underwear',
  'cleavage',
  'seductive',
  '泳装',
  '内衣',
  '性感',
  '撩人',
];

/** 关键词扫描：显式/敏感双命中取高（explicit > sensitive），未命中 safe */
function keywordRating(corpus: string): Rating {
  const low = corpus.toLowerCase();
  if (EXPLICIT_MARKERS.some((m) => low.includes(m))) return 'explicit';
  if (SENSITIVE_MARKERS.some((m) => low.includes(m))) return 'sensitive';
  return 'safe';
}

/**
 * 定档（spec §5.2）：显式输入优先——输入非空时关键词不覆盖用户声明（不升级、不记 escalatedFrom）；
 * 输入缺省时按关键词定档，自 safe 地板提升时记 escalatedFrom='safe'（供编排层出 rating_escalated advisory）。
 */
export function resolveRating(
  input: Rating | undefined,
  corpus: string,
): { rating: Rating; escalatedFrom?: Rating; source: 'input' | 'keyword' } {
  if (input) return { rating: input, source: 'input' };
  const kw = keywordRating(corpus);
  return kw === 'safe'
    ? { rating: 'safe', source: 'keyword' }
    : { rating: kw, escalatedFrom: 'safe', source: 'keyword' };
}

/**
 * slots → 有效分级（spec §5.3）：slots.rating > explicit 布尔 > 全槽关键词扫描 > safe。
 *
 * 入参用**结构类型**而不是某个 pack 的 `AnimaSlots`：定档只依赖「一个 rating 槽 + 一个
 * explicit 布尔 + 任意可枚举的字符串槽」，这属于 kernel 的通用分级能力（§7 共享判定表：
 * safety 预检归 kernel）。此处不 import 任何 pack 的类型，避免 kernel → pack 的反向依赖
 * （D1 一并把 `RATING_SEEDS` 的模型词表下沉到对应 pack 的 audit 目录）。
 */
export interface RatingSlotsLike {
  rating?: Rating;
  explicit?: boolean;
}

/**
 * 入参放宽为 `object`：`AnimaSlots` 等 pack 侧 interface 没有字符串索引签名，若把
 * `RatingSlotsLike` 写成「带索引签名」的形状，所有 pack slots 类型都会被 TS 拒绝赋值
 * （"Index signature for type 'string' is missing"）。放宽后由函数内部做一次受控读取，
 * 既保住 kernel 不依赖 pack 类型，也让各 pack 的 slots 形状都能直接传入。
 */
export function resolveEffectiveRating(slots: object): Rating {
  const s = slots as RatingSlotsLike & Record<string, unknown>;
  if (s.rating) return s.rating;
  if (s.explicit === true) return 'explicit';
  const pieces: string[] = [];
  for (const value of Object.values(s)) {
    if (Array.isArray(value)) pieces.push(...value.map((t) => String(t)));
    else if (typeof value === 'string') pieces.push(value);
  }
  return keywordRating(pieces.join(' '));
}
