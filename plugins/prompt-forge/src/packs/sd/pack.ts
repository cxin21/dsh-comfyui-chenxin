/**
 * Stable Diffusion 模型包（P3 第三 pack 证明）。
 *
 * ★ 目的（spec §11）：证明「加一个新模型」只需新增 src/packs/<id>/**、registry 的
 *   PACKS 一行、docs/packs/<id>.md——kernel/ 与 tools/ 零改动。本 pack 是 sd 的
 *   **待归化占位**：status='pending'，不注册 sd 方言，run 明确拒绝出稿，绝不伪装成
 *   可运行（避免破坏现有 sd → DIALECT_NOT_AVAILABLE 契约，见 dialect/registry.test.ts）。
 * ★ sd 专属角色与 persona：prompt-writer / negative-designer 的正文是 sd 场景专用
 *   （tag 权重序列 + 分层负向），与 anima 的 5 角色、h3 的 5 角色零复用。
 */
import type {
  ModelPack, PackInput, PackDeps, PackOutcome, AgentTeam, DataBlock, RoleContext,
} from '../../kernel/pack/types.js';
import type { Target } from '../../kernel/pack/types.js';

const schema = (name: string) => ({ name, json: { type: 'object' as const } });
const inputBlocks = (ctx: RoleContext): readonly DataBlock[] => [{ tag: 'input', body: ctx.input }];

/**
 * SD 专属角色（P3 占位的最小团队）。persona 用 sd 自己的语言写，不复用 anima/h3。
 * 注：未来 sd 方言归化后，这两个角色可扩展为完整 pipeline；现在仅证明 pack 形状可装配。
 */
export const sdTeam: AgentTeam = {
  roles: {
    'prompt-writer': {
      id: 'prompt-writer',
      name: 'pm-sd-prompt-writer',
      persona: [
        '你是 Stable Diffusion 正向提示词撰写者。',
        '输出为英文 tag 序列，按「质量锚 → 主体 → 细节 → 构图 → 镜头 → 风格」排序；',
        '权重词与 BREAK 分段只在你确定语法时用，不臆造 LoRA 触发词。',
        '不要输出自然语言段落，也不要解释你的选择。',
      ].join('\n'),
      outputSchema: schema('SDPositivePrompt'),
      blocks: inputBlocks,
      rules: ['tag 主体优先', '不臆造触发词', '无解释性散文'],
      tools: [],
    },
    'negative-designer': {
      id: 'negative-designer',
      name: 'pm-sd-negative-designer',
      persona: [
        '你是 Stable Diffusion 负向提示词设计者。',
        '输出分层负向 tag：质量锚（worst quality/low quality）、伪影（blurry/jpeg artifacts）、',
        '解剖（extra limbs/bad hands）、内容安全（child/loli/shota）依次排列。',
        '只输出负向 tag，不重复正向内容。',
      ].join('\n'),
      outputSchema: schema('SDNegativePrompt'),
      blocks: inputBlocks,
      rules: ['负向分层', '不重复正向', '内容安全锚必备'],
      tools: [],
    },
  },
};

const sdPack: ModelPack = {
  id: 'sd' as Target,
  label: 'Stable Diffusion（待归化占位）',
  status: 'pending',
  // dialect 未归化：保持 undefined 造型，不注册 sd 方言（不破坏 DIALECT_NOT_AVAILABLE 契约）。
  dialect: undefined as unknown as ModelPack['dialect'],
  agents: sdTeam,

  async run(_input: PackInput, _deps: PackDeps): Promise<PackOutcome> {
    throw new Error('sd pack 待归化：方言与 pipeline 尚未实现，不可出稿');
  },
};

export default sdPack;
