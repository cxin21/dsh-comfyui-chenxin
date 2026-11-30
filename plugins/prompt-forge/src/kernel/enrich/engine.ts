/**
 * enrich 引擎（spec §2）：LLM 扩写一句话意图 → 七维度 EnrichedBrief。
 *
 * - provider 复用 eval/critic.ts 的 CriticProvider 类型（persona/schema/user 三段注入，mock 友好）；
 * - outputLang（spec §2.2/§4）：由 `spec.langPolicy` 决定
 *     locked-en         → 恒 'en'（anima：显式传 zh 也直接纠正，advisory 语义由接线层承担）
 *     explicit-or-detect→ 显式优先，否则 detectLanguage(userInput) 映射（中文→zh，日本語→ja，其他→en）
 * - 降级铁律（spec §2.1/§6）：provider 抛错 / parse 失败 / schema 不合 / 大小超限 → { skipped: true, reason }，
 *   永不抛出、永不静默截断。
 *
 * §7 方向约束：本文件**不含任何模型名字面量**。所有随模型而变的内容
 * （persona / schema 追加字段 / 是否消费艺术指导卡 / outputLang 策略）由 pack 通过
 * `EnrichSpec` 注入；kernel 只做装配与降级。
 */
import type { CriticProvider } from '../eval/critic.js';
import type { Rating } from '../types.js';
import { detectLanguage } from '../llm/detect-language.js';
import { validateBrief } from './brief.js';
import type { EnrichedBrief } from './brief.js';
import type { EnrichSpec } from './spec.js';
import { buildArtDirectionMenu, artDirectionCardOf, type ArtDirectionField } from './art-direction.js';

export type { EnrichSpec, EnrichLangPolicy } from './spec.js';

export type EnrichResult = { brief: EnrichedBrief } | { skipped: true; reason: string };

function stripFences(text: string): string {
  return text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
}

function buildSchema(spec: EnrichSpec): string {
  const item = `{ "text": "维度内容（≤200 字符）", "source": "user" | "enriched" }`;
  // Round8 T3Q：是否追加 artDirection 由 pack 声明（anima 有、h3 无），kernel 不分派
  const extras = spec.schemaExtras ?? '';
  return `{
  "outputLang": "en" | "zh" | "ja",
  "subject": [${item}],
  "scene": [${item}],
  "composition": [${item}],
  "lighting": [${item}],
  "color": [${item}],
  "style": [${item}],
  "mood": [${item}],${extras}
  "nameAnchors": [{ "original": "用户原角色名", "anchored": "英文锚定名" }]
}`;
}

function buildUser(input: {
  spec: EnrichSpec;
  userInput: string;
  artDirection?: Record<string, string>;
  recommendations?: Array<{ field: string; cardId: string; reason: string }>;
}): string {
  const langRule =
    input.spec.langPolicy === 'locked-en'
      ? 'outputLang 固定为 en（本目标方言锁英文）。'
      : 'outputLang 按用户输入语言或显式指定给出（zh/ja/en）。';
  const lines = [
    `target=${input.spec.id}`,
    '',
    '用户原始输入：',
    input.userInput,
    '',
    // Round7 T3：与 persona 的语义级保留规则同步——字面「原样保留，不改写」会让中文 user 条目穿透英文 brief
    '要求：source=user 仅用于用户显式指定的内容（语义与指代保留、不得增删要素，语言必须改写为 outputLang 对应语言）；其余全部标 source=enriched。',
    `每维度 ≤6 条、单条 ≤200 字符。${langRule}`,
    // 2026-09-12 真实样本：enrich 子代理曾试图调用 prompt_author（套娃）——one-shot 禁工具
    '本任务为 one-shot 结构产出：不要调用任何工具，输出仅限要求的 JSON。',
  ];
  // Round8 T3Q：消费艺术指导卡的 pack 才渲染卡库清单（id+name+tags），供 LLM 先选卡、再按组合拳扩写
  if (input.spec.usesArtDirection) lines.push('', buildArtDirectionMenu());
  // 2026-09-12 P1：调用方显式指定卡（prompt_author.art_direction）——必须回写 brief.artDirection 并按组合拳扩写
  const specified = Object.entries(input.artDirection ?? {});
  if (input.spec.usesArtDirection && specified.length > 0) {
    lines.push(
      '',
      '调用方已指定的艺术指导卡片（硬要求：把每个卡片 id 原样写入 brief.artDirection 对应字段，并把该卡片的配套 tag 融入对应维度的扩写；不得替换为其他卡片）：',
    );
    for (const [field, id] of specified) {
      const card = artDirectionCardOf(field as ArtDirectionField, id);
      if (card) lines.push(`- ${field}=${card.id}（${card.name}）: ${card.tags.join(', ')}`);
    }
  }
  // spec §7 P2/§6.2：T10 推荐器输出作为【推荐先验】注入——LLM 仍做最终设计决策，每类至多 1 张
  const recs = input.recommendations ?? [];
  if (recs.length > 0) {
    lines.push(
      '',
      '【推荐先验】艺术指导推荐器建议——来源：确定性规则推荐器基于缺失维度（reason 给出依据）从固定设计卡库选出的候选，非用户指令；采纳与否由你做最终设计决策，每类至多 1 张：',
    );
    for (const r of recs) lines.push(`- ${r.field}: ${r.cardId}（${r.reason}）`);
  }
  return lines.join('\n');
}

/** detectLanguage（'中文'|'日本語'|'English'）→ brief outputLang（'zh'|'ja'|'en'，其他归 en）。 */
function mapDetectedLang(detected: string): EnrichedBrief['outputLang'] {
  if (detected === '中文') return 'zh';
  if (detected === '日本語') return 'ja';
  return 'en';
}

/** spec §2.2/§4：目标方言的最终 outputLang（在 validate 之后由代码强制，不信任 LLM 输出）。 */
function resolveOutputLang(
  spec: EnrichSpec,
  explicit: EnrichedBrief['outputLang'] | undefined,
  userInput: string,
): EnrichedBrief['outputLang'] {
  if (spec.langPolicy === 'locked-en') return 'en';
  if (explicit !== undefined) return explicit;
  return mapDetectedLang(detectLanguage(userInput));
}

/**
 * runEnrich：扩写引擎入口。永不抛出；任何故障路径返回 { skipped: true, reason }：
 * - provider 抛错 → enrich_llm_error
 * - JSON parse 失败 / schema 不合 → enrich_invalid_schema
 * - 大小超限（validateBrief brief_too_large）→ brief_too_large（不截断，整体降级）
 * - Round8 T3Q：未知/跨类目艺术指导卡片 id（validateBrief invalid_art_direction）→ invalid_art_direction（整体降级）
 */
export async function runEnrich(input: {
  /** 目标规格（persona / schema 追加字段 / 卡库消费 / outputLang 策略）——由 pack 提供 */
  spec: EnrichSpec;
  userInput: string;
  /** 显式指定优先（仅 explicit-or-detect 策略生效；locked-en 策略忽略） */
  outputLang?: EnrichedBrief['outputLang'];
  provider: CriticProvider;
  /** 2026-09-12 P1：调用方显式指定的艺术指导卡（prompt_author.art_direction；仅 usesArtDirection 的 pack 消费） */
  artDirection?: Record<string, string>;
  /** spec §7 P2：内容分级 → persona【内容分级】块（缺省 safe；不消费分级的 pack 自行忽略） */
  rating?: Rating;
  /** spec §6.2：T10 推荐器输出 → user 段【推荐先验】块（有推荐时渲染，LLM 仍做最终设计决策） */
  recommendations?: Array<{ field: string; cardId: string; reason: string }>;
}): Promise<EnrichResult> {
  try {
    const raw = await input.provider({
      persona: input.spec.buildPersona({ rating: input.rating }),
      schema: buildSchema(input.spec),
      user: buildUser({
        spec: input.spec,
        userInput: input.userInput,
        artDirection: input.artDirection,
        recommendations: input.recommendations,
      }),
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripFences(raw));
    } catch {
      return { skipped: true, reason: 'enrich_invalid_schema' };
    }
    const validated = validateBrief(parsed);
    if (!validated.ok) {
      // 形状/schema 不合归一为 enrich_invalid_schema；专属降级 reason 保留（不修补，整体降级）：
      // 大小超限 brief_too_large；Round8 T3Q 未知/跨类目卡片 id invalid_art_direction
      const reason =
        validated.reason === 'brief_too_large' || validated.reason === 'invalid_art_direction'
          ? validated.reason
          : 'enrich_invalid_schema';
      return { skipped: true, reason };
    }
    const brief: EnrichedBrief = {
      ...validated.brief,
      outputLang: resolveOutputLang(input.spec, input.outputLang, input.userInput),
    };
    return { brief };
  } catch {
    return { skipped: true, reason: 'enrich_llm_error' };
  }
}
