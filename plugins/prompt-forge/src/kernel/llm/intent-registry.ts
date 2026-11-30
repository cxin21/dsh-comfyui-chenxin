/**
 * Intent 规格注册表（§7：kernel 提供机制，pack 声明内容）。
 *
 * 为什么需要它：intent 的两条 transport（direct / subagent）与 taskText 装配骨架都属
 * kernel 共享层，但「用哪段 persona / 哪份 schema / 怎么把输出解析成 AuthorDraft」
 * 是**模型专属**的知识（anima 产 slots / 语义蓝图，h3 产 shots，两者没有一句可共享）。
 *
 * 形态沿方言注册表（`kernel/dialect/registry.ts`）同一套：pack 模块导入即注册（副作用），
 * kernel 只按 id 查表、不认识任何模型名 —— 满足三条硬约束里的「kernel 零 target 分支」。
 */
import type { PackIntentDraft } from '../pack/types.js';

/** 一种意图形态的完整声明（persona/schema 正文 + 输出解析）。 */
export interface IntentFormSpec {
  persona: string;
  schema: string;
  /** 输出文本 → AuthorDraft（含各自的宽松抽取与归一化）。 */
  parse(text: string): PackIntentDraft;
  /** task_rules 块正文（仅 semantic 形态用；legacy 形态不注入 rules 块）。 */
  rules?: string;
}

/**
 * 一个模型的意图规格。
 *
 * - `semantic`：compositing 形态（分区 taskText + 语义蓝图解析）
 * - `legacy`：slots/shots 直译形态
 * - `blueprint`：蓝图形态（persona/schema 由 pack 覆盖；缺省回落 kernel 的共享蓝图常量）
 */
export interface IntentSpec {
  /** 与方言 id 对齐（anima / h3 / ...），供 transport 按 req.target 查表。 */
  id: string;
  /** 已声明的 pack 执行角色；有受保护的 WorkflowEngine 时 intent 调用必须使用它。 */
  executionRoleId?: string;
  /**
   * 形态声明（缺省 legacy）。
   *
   * `'blueprint'` 是**共享伪形态**（不是模型）：它产出的蓝图要被各模型自己的投影器消费，
   * 因此 persona/schema/parse 由 kernel 共享常量提供，这里只用声明让 kernel 判定走哪条分支，
   * 不写任何按模型名字面量比较的分支。
   */
  form?: 'blueprint';
  semantic?: IntentFormSpec;
  legacy?: IntentFormSpec;
  blueprint?: { persona?: string; schema?: string };
}

const SPECS = new Map<string, IntentSpec>();

export function registerIntentSpec(spec: IntentSpec): void {
  SPECS.set(spec.id, spec);
}

export function getIntentSpec(id: string): IntentSpec | undefined {
  return SPECS.get(id);
}

/** 测试/装配用：清空注册表（生产路径不调用）。 */
export function clearIntentSpecs(): void {
  SPECS.clear();
}

/** 便于 pack 在校验期自检「本 id 是否已注册」（重复注册 = 后写覆盖，装配期应报错）。 */
export function hasIntentSpec(id: string): boolean {
  return SPECS.has(id);
}

export type { PackIntentDraft as AuthorDraft, PackIntentRequest as AuthorIntentRequest } from '../pack/types.js';
