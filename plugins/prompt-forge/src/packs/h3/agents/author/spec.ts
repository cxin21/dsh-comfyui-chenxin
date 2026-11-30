/**
 * H3 意图规格（§3：角色自包含；§7：kernel 只提供机制，内容归 pack）。
 *
 * 只有 legacy（shots 直译）形态：h3 的新鲜请求已迁到 directing 五槽位管线（spec
 * 2026-09-17-h3-agentic-directing-pipeline-design §3），semantic/blueprint 形态不适用
 * （blueprint 走 kernel 共享的蓝图 persona/schema + parseBlueprintJson）。
 *
 * 输出契约：`{ duration_seconds, references[], shots[] }`，缺字段补默认（duration 10s / 空数组）。
 */
import type { IntentSpec } from '../../../../kernel/llm/intent-registry.js';
import { registerIntentSpec } from '../../../../kernel/llm/intent-registry.js';
import type { PackIntentDraft } from '../../../../kernel/pack/types.js';
import type { H3ShotsInput } from '../../dialect/h3-shots.js';
import { H3_PERSONA, H3_SCHEMA } from './personas.js';

/** 直译形态的解析：剥 fence → JSON.parse → shots 契约补全。 */
function parseH3Shots(text: string): PackIntentDraft {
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
  const o = (obj ?? {}) as {
    duration_seconds?: unknown;
    references?: unknown;
    shots?: unknown;
  };
  const shots: H3ShotsInput = {
    duration_seconds: Number(o.duration_seconds ?? 10),
    references: Array.isArray(o.references) ? o.references : [],
    shots: Array.isArray(o.shots) ? o.shots : [],
  } as H3ShotsInput;
  return { shots };
}

export const h3IntentSpec: IntentSpec = {
  id: 'h3',
  executionRoleId: 'beat-director',
  legacy: {
    persona: H3_PERSONA,
    schema: H3_SCHEMA,
    parse: parseH3Shots,
  },
};

/** 副作用注册：dialect/h3.ts 与 pack 装配均 import 本文件即完成注册。 */
export function registerH3IntentSpec(): void {
  registerIntentSpec(h3IntentSpec);
}

registerH3IntentSpec();
