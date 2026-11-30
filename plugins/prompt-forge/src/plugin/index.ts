import z from '@deepseek-ai/schemastery';
import type { Context } from '@deepseek-ai/cordis';
import { settingsNamespace, type SettingsScope } from '../kernel/compat/settings-namespace.js';
import { registerExpandTool } from '../tools/prompt-expand.js';
import { registerReverseTool } from '../tools/prompt-reverse.js';
import { registerMinimaxTool } from '../tools/minimax-scenario.js';
import { registerProfileListTool, type ProfileScope } from '../tools/profile-list.js';
import { registerAuthorTool } from '../tools/prompt-author.js';
import { RoleToolGuard } from '../kernel/grants/enforce.js';
import { registerCompileTool } from '../tools/prompt-compile.js';
import { registerCatalogSearchTool } from '../tools/catalog-search.js';
import { registerCatalogRelationsTool } from '../tools/catalog-relations.js';
import { registerCatalogBuildTool } from '../tools/catalog-build.js';
import { registerCatalogArtistAddTool } from '../tools/catalog-artist-add.js';
import { registerAuditTool } from '../tools/prompt-audit.js';
import { registerFeedbackTool } from '../tools/prompt-feedback.js';
import { registerStyleListTool } from '../tools/style-list.js';
import { registerStyleSaveTool } from '../tools/style-save.js';
import { setCustomProfileSource } from '../resolver/profiles/source.js';
import { setBuiltinFilter } from '../resolver/profiles/index.js';
import {
  migrateLegacySettingsSection,
  registerOverridesNamespace,
  registerOrReuseNamespace,
} from '../kernel/profiles/storage-v2.js';
import '../packs/anima/dialect/index.js';
import '../packs/h3/dialect/index.js';
import { setPresetRoot } from '../kernel/resources/resolve.js';
import { assemble, assertRegisteredTools } from './assemble.js';
import { Config, type Config as ConfigShape } from './config.js';

export const name = 'prompt-forge';
// #30（host 0.2.2-rc.5）：subagents.start seam 被移除后，apply 期硬接线会拒载——
// transport 改为调用期按能力解析（#31 起 team-only，subagent-v2 走 startActivation）。
// #40（2026-11-24 A/B 实测）：host 守卫代理对未声明 inject 的 ctx 属性**访问即抛**
// （"cannot get property 'subagents' without inject"），可选链救不了——必须显式声明
// 'subagents' 让 host 注入，否则 team-only 路径全线崩。host 无 subagents 服务的旧环境
// 由 transport 层的 try/catch 探测兜底（探测失败=不可用，走 transport_unavailable 口径）。
export const inject = ['tools', 'llm', 'settings', 'subagents'];
export { Config };

export function apply(ctx: Context, config: ConfigShape) {
  const ns = settingsNamespace('prompt-forge-custom-profiles');
  // register-or-reuse：同进程重复 mount（失败重试 / standing 重建）时复用既有注册，不让 mount 失败。
  // namespace 复用语义不在 issue 17 的卸载合同里，仍在 effect 外注册。
  const scope: SettingsScope<{ customProfiles: Record<string, string> }> = registerOrReuseNamespace(
    ctx,
    ns,
    z.object({
      customProfiles: z.dict(z.string(), z.string()).default({}),
    }),
  );
  // prompt-master → prompt-forge 改名（2026-11-22）：老用户数据在旧 key 下，注册后一次性惰性迁移。
  migrateLegacySettingsSection(ctx, ns, 'prompt-master-custom-profiles', 'customProfiles');

  // Ruling #2 显式适配：真实 get() 返回 {customProfiles}，ProfileScope 期望直接表
  const profileScope: ProfileScope = {
    get: () => scope.get().customProfiles ?? {},
    update: (patch) => scope.update(patch), // 形状 {customProfiles} 与真实兼容
    replace: (section) => scope.replace(section), // 同
  };

  // 内置覆盖层 namespace（Task 7 spec §7.1）→ 注入 profile_list 工具
  const overrides = registerOverridesNamespace(ctx);

  // Pack and tool names are checked before host registration or role-guard mutation.
  ctx.effect(() => {
    assemble();
    const roleGuardRef: { current?: RoleToolGuard } = {};
    const tools = [
      registerExpandTool(ctx, config),
      registerReverseTool(ctx, config),
      registerMinimaxTool(ctx, config),
      registerProfileListTool(ctx, config, { scope: profileScope, overrides }),
      registerAuthorTool(ctx, config, () => roleGuardRef.current),
      registerCompileTool(ctx),
      registerCatalogSearchTool(ctx, config),
      registerCatalogRelationsTool(ctx, config),
      registerCatalogBuildTool(ctx, config),
      registerCatalogArtistAddTool(ctx, config),
      registerAuditTool(ctx, config),
      registerFeedbackTool(ctx, config),
      registerStyleListTool(ctx, config),
      registerStyleSaveTool(ctx, config),
    ];
    assertRegisteredTools(tools);

    const roleGuard = new RoleToolGuard(ctx);
    roleGuardRef.current = roleGuard;
    const disposers: Array<() => void> = [];
    try {
      setPresetRoot(config.presetRoot);
      setCustomProfileSource(() => Object.entries(profileScope.get()).map(([id, profileJson]) => ({ id, profileJson })));
      setBuiltinFilter((id) => overrides.all()[id]?.enabled === false);
      for (const tool of tools) disposers.push(ctx.tools.register(tool));
      return () => {
        for (const d of disposers) d();
        roleGuardRef.current = undefined;
        roleGuard.dispose();
        setBuiltinFilter(undefined);
        setCustomProfileSource(null);
        setPresetRoot(undefined);
      };
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose();
      roleGuardRef.current = undefined;
      roleGuard.dispose();
      setBuiltinFilter(undefined);
      setCustomProfileSource(null);
      setPresetRoot(undefined);
      throw error;
    }
  }, 'prompt-forge.tools');
}
