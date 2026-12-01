/**
 * 模型包注册表（设计稿 §9）。
 *
 * 这是「加一个新模型」的**唯一装配改动点**：把 pack 加进 PACKS 数组即可。
 * kernel/ 与 tools/ 不得按 target 分支（三条硬约束之一）——所有按模型的差异
 * 都封装在 pack 内部，注册表只做 id → pack 的查表。
 *
 * prompt-author、prompt-compile、prompt-audit 均通过 pack.run 进入模型包；
 * 注册表与 pack.run 由 tests/kernel/registry.test.ts 验证形状与转发等价。
 */
import type { ModelPack } from '../kernel/pack/types.js';
import type { Target } from '../kernel/pack/types.js';
import animaPack from '../packs/anima/pack.js';
import h3Pack from '../packs/h3/pack.js';
import krea2Pack from '../packs/krea2/pack.js';

/** 所有已装配的 pack。顺序即工具层枚举顺序；三者均为 ready。 */
export const PACKS: readonly ModelPack[] = [animaPack, h3Pack, krea2Pack];

const BY_ID = new Map<Target, ModelPack>(PACKS.map((p) => [p.id, p]));

/** 按 id 取 pack；未知 id → undefined（调用方决定 fail-fast 或返回 dialect_not_available）。 */
export function getPack(id: string): ModelPack | undefined {
  return BY_ID.get(id as Target);
}

/** 列出所有 ready 的 pack id。 */
export function listReadyPacks(): Target[] {
  return PACKS.filter((p) => p.status === 'ready').map((p) => p.id);
}

/** §9：列出全部已装配的 pack（含 pending）。 */
export function listPacks(): readonly ModelPack[] {
  return PACKS;
}

/** §9 启动校验失败：pack 装配期不自洽。fail-fast，不允许「带着坏 pack 起服务」。 */
export class PackAssemblyError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`[pack-assembly] ${code}: ${message}`);
    this.name = 'PackAssemblyError';
  }
}

/**
 * §9 启动校验：apply 期对注册表做自洽性检查。
 *
 * 三条不变式（对应 spec §9 的 assert*）：
 *   1. id 唯一 —— 重复 id 会让 `getPack` 静默取到前者，另一个 pack 永远不可达。
 *   2. `dialect.id === pack.id` —— 方言与 pack 是同一模型的两种视图，不一致说明装配错配
 *      （典型：复制 pack 改了 id 但忘改 dialect）。
 *   3. 角色非空 —— 空团队会让编排器在第一步就找不到 runner，报错点离根因很远。
 *
 * 只校验**形状自洽**，不校验内容质量（persona 是否合理由评审与真实出稿负责）。
 *
 * pending pack 的 `dialect` 允许缺省（sd/_template 就是靠这一点保持 DIALECT_NOT_AVAILABLE
 * 契约：占位 pack 不注册方言，工具层查不到就返回 unavailable）。因此 dialect 一致性
 * 只对 ready pack 强制——否则占位 pack 会让整包启动失败。
 */
export function assertPacks(packs: readonly ModelPack[] = PACKS): void {
  const seen = new Set<string>();
  for (const pack of packs) {
    if (typeof pack.id !== 'string' || pack.id.trim() === '') {
      throw new PackAssemblyError('empty_pack_id', 'pack.id 为空');
    }
    if (seen.has(pack.id)) {
      throw new PackAssemblyError('duplicate_pack_id', `pack id 重复：${pack.id}`);
    }
    seen.add(pack.id);
    if (pack.status === 'ready' && pack.dialect?.id !== pack.id) {
      throw new PackAssemblyError(
        'dialect_id_mismatch',
        `pack ${pack.id} 的 dialect.id=${String(pack.dialect?.id)}，两者必须一致`,
      );
    }
    const roles = Object.keys(pack.agents?.roles ?? {});
    if (roles.length === 0) {
      throw new PackAssemblyError('empty_agents', `pack ${pack.id} 没有任何角色`);
    }
    if (typeof pack.run !== 'function') {
      throw new PackAssemblyError('missing_run', `pack ${pack.id} 缺少 run()`);
    }
  }

  // §9 加载期自检独立成第二轮：结构不变式（id / 方言 / 角色 / run）必须先全部通过，
  // 再碰资源。否则某个 pack 的资源缺失（如知识快照尚未下载）会先抛 assertReady 错误，
  // 把「注册表里有重复 id」这类结构错误盖掉——症状离根因更远，正是本函数要防的事。
  // 失败统一归一为 PackAssemblyError，避免把宿主看到的裸 Error 与装配错误混在一起。
  for (const pack of packs) {
    if (typeof pack.assertReady !== 'function') continue;
    try {
      pack.assertReady();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new PackAssemblyError('pack_assert_ready_failed', `pack ${pack.id} 自检失败：${detail}`);
    }
  }
}
