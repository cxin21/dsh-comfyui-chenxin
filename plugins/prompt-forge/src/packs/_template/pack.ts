/**
 * 新模型 pack 骨架模板（设计稿 §5/§11）。
 *
 * 加一个新模型的全部改动面：
 *   1) 复制本目录为 src/packs/<id>/，填 pack.ts（persona / rules / run）；
 *   2) 在 src/plugin/registry.ts 的 PACKS 数组加一行；
 *   3) dialect/<id>.ts + audit/rules-<id>.ts（方言与审计规则）。
 * kernel/ 与 tools/ 零改动——这是验收判据（spec §11）。
 *
 * 本模板 status='pending'，不会被 registry 装配；仅作结构参考，不参与运行。
 */
import type { ModelPack, PackInput, PackDeps, PackOutcome, AgentTeam } from '../../kernel/pack/types.js';
import type { Target } from '../../kernel/pack/types.js';

const templateTeam: AgentTeam = { roles: {} };

const templatePack: ModelPack = {
  id: 'generic' as Target,
  label: '（模板）新模型',
  status: 'pending',
  // dialect 由具体 pack 从 dialect 注册表解析后注入（见 packs/anima、packs/h3）
  dialect: undefined as unknown as ModelPack['dialect'],
  agents: templateTeam,
  async run(_input: PackInput, _deps: PackDeps): Promise<PackOutcome> {
    throw new Error('模板 pack 不可运行：复制为 packs/<id>/ 并实现 run');
  },
};

export default templatePack;
