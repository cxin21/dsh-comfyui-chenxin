/**
 * Anima 意图规格（§3：角色自包含；§7：kernel 只提供机制，内容归 pack）。
 *
 * 两种形态：
 *  - semantic（compositing 默认路径）：persona/schema 走 `ANIMA_SEMANTIC_*`，解析走
 *    `parseSemanticBlueprint`（含 tag_in_blueprint 门）
 *  - legacy（slots 直译，历史路径）：persona/schema 走 `ANIMA_PERSONA`/`ANIMA_SCHEMA`，
 *    输出为 slots JSON，经 `normalizeSlots` 归一化（narrative 强转 string，其余槽强转 string[]）
 */
import type { IntentSpec } from '../../../../kernel/llm/intent-registry.js';
import { registerIntentSpec } from '../../../../kernel/llm/intent-registry.js';
import { parseSemanticBlueprint } from '../../../../kernel/store/blueprint-analyzer.js';
import type { PackIntentDraft } from '../../../../kernel/pack/types.js';
import type { AnimaSlots } from '../../dialect/index.js';
import {
  ANIMA_PERSONA,
  ANIMA_SCHEMA,
  ANIMA_SEMANTIC_PERSONA,
  ANIMA_SEMANTIC_RULES,
  ANIMA_SEMANTIC_SCHEMA,
} from './personas.js';

/** LLM 输出形状兜底：narrative 强转 string；其余槽强转 string[]（数组→join / 标量→[标量] / null→[]） */
export function normalizeSlots(raw: unknown): AnimaSlots {
  if (!raw || typeof raw !== 'object') return {} as AnimaSlots;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === 'narrative') {
      out[k] =
        typeof v === 'string'
          ? v
          : Array.isArray(v)
            ? (v as unknown[]).map(String).join(' ')
            : v == null
              ? ''
              : String(v);
    } else {
      out[k] = Array.isArray(v) ? (v as unknown[]).map((x) => String(x)) : v == null ? [] : [String(v)];
    }
  }
  return out as AnimaSlots;
}

/** 直译形态的解析：剥 fence → JSON.parse → slots 归一化。 */
function parseAnimaSlots(text: string): PackIntentDraft {
  // 剥离 markdown code fence 与前后非 JSON 杂质（LLM 常见 ```json ... ``` 包裹）
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const cleaned = (fenced && fenced[1] !== undefined ? fenced[1] : text).trim();
  let obj: unknown;
  try {
    obj = JSON.parse(cleaned);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'parse failed';
    throw new Error(`Intent Provider 输出非 JSON：${msg}（原始片段：${cleaned.slice(0, 200)}）`);
  }
  const slots = (obj as { slots?: unknown } | null)?.slots;
  return { slots: normalizeSlots(slots) };
}

export const animaIntentSpec: IntentSpec = {
  id: 'anima',
  executionRoleId: 'author',
  semantic: {
    persona: ANIMA_SEMANTIC_PERSONA,
    schema: ANIMA_SEMANTIC_SCHEMA,
    rules: ANIMA_SEMANTIC_RULES,
    parse(text) {
      const r = parseSemanticBlueprint(text);
      return { semantic: r.semantic, missing: r.missing };
    },
  },
  legacy: {
    persona: ANIMA_PERSONA,
    schema: ANIMA_SCHEMA,
    parse: parseAnimaSlots,
  },
};

/** 副作用注册：dialect/anima.ts 与 pack 装配均 import 本文件即完成注册。 */
export function registerAnimaIntentSpec(): void {
  registerIntentSpec(animaIntentSpec);
}

registerAnimaIntentSpec();
