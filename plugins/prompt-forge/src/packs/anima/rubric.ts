/** Anima 方言评审 rubric（spec §2.2）：阈值进 rubric 不进代码。
 *  D10（外部基准 2026-09）：aesthetics 单维拆为 composition / lighting-color /
 *  aesthetic-vocabulary 三维，与 ANIMA_PERSONA 的设计规范同源（构图占比/景别一致、
 *  光源物件写法与色彩主次、词表信息密度），使评委从「查结构」升级为「评设计」。
 *  2026-09-12（用户批准的 spec 变更）：negative-template 口径修订——负面提示词由编译
 *  模板生成、修复层不可修改，原「缺主体排除=minor」是修复路径无法执行的死信 finding
 *  （真实样本两轮复现）；改为仅评模板存在性与正负冲突，主体排除建议走 praise 段。 */
import type { DialectRubric } from '../../kernel/eval/rubric-contract.js';

export const ANIMA_RUBRIC: DialectRubric = {
  dimensions: [
    {
      id: 'tag-order',
      weight: 0.1,
      instruction:
        '检查 tag 顺序是否符合权重序：人数→主体身份→画师→外观/服装→动作→表情→景别/视角→场景→氛围。错位 ≤2 处=minor；≥3 处，或人数/身份/画师三类中有一类整体落到外观之后=major。',
    },
    {
      id: 'contradiction',
      weight: 0.2,
      instruction:
        '检测 tag 自相矛盾（如 1girl+multiple boys、smile+crying、open mouth+closed mouth、solo+多人）、正负面提示词互相冲突。任何矛盾=blocker。',
    },
    {
      id: 'tag-evidence',
      weight: 0.15,
      instruction:
        '抽查非通用 tag 在 catalog 的证据（用 catalog 工具）；miss 的 tag 给出 canonical 替代。无证据 tag>2 个=blocker。',
    },
    {
      id: 'negative-template',
      weight: 0.1,
      instruction:
        '负面提示词由编译模板生成，修复层不可修改——本维度仅评模板本身：缺标准质量模板（worst quality/low quality/score 系列）=major；负面项与正面 tag 语义冲突=major。主体相关排除项（bad hands/extra arms 等）属改进建议：写入 praise 段，不作为 finding。',
    },
    {
      id: 'composition',
      weight: 0.15,
      instruction:
        '评构图设计（用 aesthetics 工具）：是否有唯一明确景别；景别与 tag 一致（close-up 不得残留鞋袜/全身 tag）；主体占比/布局/背景层级是否在 NL 说明。缺景别=minor；close-up 稿残留鞋袜/全身 tag ≥1 个或全身稿出现特写专属 tag=major；NL 里 0 处布局描述=major。',
    },
    {
      id: 'lighting-color',
      weight: 0.15,
      instruction:
        '评光影与色彩设计（用 aesthetics 工具）：光源是否写作场景物件且无光效禁词（sunlight/moonlight/rim light 等）；人物曝光是否明确；色彩是否有主次（一个主色+≤2 辅助）。禁用光效词 ≥1 个=major；无光源描述=minor；主色 ≥3 个且无主次区分=major。',
    },
    {
      id: 'aesthetic-vocabulary',
      weight: 0.15,
      instruction:
        '评词表信息密度（用 aesthetics 工具）：抽象词（beautiful/cinematic 等）≥3 个或占到 tag 总数 1/3=major；自造多词短语未拆原子 tag ≥1 个=major；正面具体化建议写进 requiredFix。',
    },
  ],
  severityRules: 'blocker=出图必然错误或严重偏离；major=明显降低质量但不致命；minor=可改进瑕疵。',
  evidenceTools: ['catalog', 'aesthetics'],
  passThreshold: 80,
  // 2026-09-12：评审边界——修复层只能改槽位与 narrative。negative-template 口径已直接
  // 修订进 dimension 指令（见文件头 spec 变更注释），此处只保留通用能力边界。
  boundary: `【评审边界（硬性）】
被评审产物由「槽位编译」生成。修复层只能修改槽位与 narrative，不能修改负面提示词模板与编译行为。因此：
- 每条 requiredFix 必须指明作用槽位与目标形式（如 clothing: swordsman→删除，语义并入 holding sword），不得要求修复层做槽位之外的操作
- tag-evidence 维度的 miss 判定以产物 citations 为准；substitutions 产生的未验证形式按 minor 计（编译层责任），requiredFix 给出应采用的规范形式
【评级中立】被评审产物若声明了内容分级（rating 档位），该档位下的合法词汇与要素不得作为 finding：
评委只评该档位内的结构/一致性/美学质量；对 explicit 档产出「违反内容政策」类 finding 属无效死信，禁止输出。`,
};
