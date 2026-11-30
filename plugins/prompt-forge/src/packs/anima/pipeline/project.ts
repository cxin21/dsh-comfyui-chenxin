/**
 * anima 方言投影器（spec §8.2）：BlueprintV1 → AnimaSlots，确定性纯函数（非 LLM）。
 *
 * 本文件属于 anima pack：只被 anima 的管线与 prompt-author 的 anima 分支调用。
 * 通用件（hard 拒绝 / advisory 状态 / 负向形状净化）在 kernel，不得在此重复实现。
 */
import type { BlueprintV1 } from '../../../kernel/store/blueprint-schema.js';
import type { AnimaSlots } from '../dialect/index.js';
import { BlueprintHardNegativeError, resetProjectAdvisories } from '../../../kernel/store/blueprint-advisories.js';
import { sanitizeNegatives } from '../../../kernel/store/blueprint-preflight.js';

export function projectToAnima(bp: BlueprintV1): AnimaSlots {
  resetProjectAdvisories();
  // 2026-09-15（真实会话实证，子代理通道修复轮）：LLM 产出的蓝图可能把数组型槽位写成
  // 字符串（形状漂移）——消费点强制归一为 string[]，非数组单值包一层数组，防 .map 崩溃。
  const asTagArray = (v: unknown): string[] => {
    if (v === undefined || v === null) return [];
    if (Array.isArray(v)) return v.map((t) => String(t).trim()).filter((t) => t.length > 0);
    const s = String(v).trim();
    return s.length > 0 ? [s] : [];
  };
  const hard = (bp.core.negative ?? []).find((n) => n.severity === 'hard');
  if (hard) throw new BlueprintHardNegativeError(hard.target);

  // M5-T2（D3，design §2.3）deliberate non-mapping 留痕（防后人当 bug 修）——以下蓝图字段
  // **有意**不映射进 anima slots：
  // - core.style.palette / core.emotion：色彩主次与情绪由 narrative 职责表承载（ANIMA 蓝图 persona
  //   规则 10）；F1 裁定 color 卡走推荐先验通道，否决 palette 确定性写入（P1 non-mapping 字段
  //   零表面效果 = 假注入）。
  // - core.scene.time / core.scene.atmosphere / characters.props / characters.distinctive /
  //   characters.variant：spec §8.2 映射表无此行；时段/氛围经 scene_anchors 与 persona 引导
  //   进 scene/narrative。
  // - core.aspect_ratio：不属提示词表面（camera-anima 请求面参数，工作流层处理）。
  const image = bp.media_layer.image;
  const characters = bp.core.characters ?? [];
  const appearance = characters.flatMap((c) => c.appearance_anchors);
  const clothing = characters
    .map((c) => c.outfit)
    .filter((o): o is string => typeof o === 'string' && o.trim().length > 0);
  const character = characters.flatMap((c, i) =>
    (c.reference_slots ?? []).map((_slot, j) => `Subject ${i + 1} from <Picture ${j + 1}>`),
  );
  // B8（外部基准 2026-09）：风格画师候选 → artist 槽（裸名；grounding 命中后升 @形）
  const artist = asTagArray(bp.core.style?.artist_hints);
  // M5-T2（D3）：scene = environment（自然语言）+ scene_anchors（≤3 高影响锚点 tag），保序去重
  const scene = [
    ...new Set([
      ...(bp.core.scene?.environment && bp.core.scene.environment.trim() ? [bp.core.scene.environment] : []),
      ...asTagArray(image?.scene_anchors),
    ]),
  ];
  // M5-T2（D3）：主干槽位来源——count_gender / pose_action / expression 直映射（此前无来源，
  // 主干槽位塌陷）
  const countGender = asTagArray(image?.count_gender);
  const poseAction = asTagArray(image?.pose_action);
  const expression = asTagArray(image?.expression);
  const detailMood = [
    ...(bp.core.scene?.lighting ? [bp.core.scene.lighting] : []),
    ...(image?.lighting_detail ? [image.lighting_detail] : []),
    ...(bp.core.composition ?? []),
    ...(bp.core.style?.base ? [bp.core.style.base] : []),
    ...(bp.core.style?.theme ? [bp.core.style.theme] : []),
  ];
  const camera = [
    ...(image?.focal_length ? [image.focal_length] : []),
    ...(image?.depth_of_field ? [image.depth_of_field] : []),
    ...(image?.camera_angle ? [image.camera_angle] : []),
  ];
  const exclusions = (bp.core.negative ?? [])
    .filter((n) => n.severity === 'soft')
    .map((n) => n.target)
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0);

  const slots: AnimaSlots = {
    ...(countGender.length > 0 ? { count_gender: countGender } : {}),
    ...(appearance.length > 0 ? { appearance } : {}),
    ...(clothing.length > 0 ? { clothing } : {}),
    ...(character.length > 0 ? { character } : {}),
    ...(artist.length > 0 ? { artist } : {}),
    ...(poseAction.length > 0 ? { pose_action: poseAction } : {}),
    ...(expression.length > 0 ? { expression } : {}),
    ...(scene.length > 0 ? { scene } : {}),
    ...(detailMood.length > 0 ? { detail_mood: detailMood } : {}),
    ...(camera.length > 0 ? { camera } : {}),
    ...(exclusions.length > 0 ? { exclusions } : {}),
    ...(bp.core.narrative ? { narrative: bp.core.narrative } : {}),
    // P0 修复（t1 验收④，spec §5.1 链路完整性）：core.rating（prompt_author 确定性注入）必须
    // 映射到 slots.rating——此前投影丢弃 rating，蓝图路径组装层回退关键词扫描（同源静默降档）。
    // 缺省不写槽：裸蓝图（未经 prompt_author 注入）维持「无声明 → 关键词回退」既有语义。
    ...(bp.core.rating ? { rating: bp.core.rating } : {}),
  };
  return slots;
}

/**
 * §11 Level 1 确定性预修（anima 侧）：image 蓝图没有 duration / shots 约束，
 * 只剩「负向条目形状净化」这一步（与 h3 共用 kernel 的 sanitizeNegatives）。
 */
export function preflightRepairAnima(bp: BlueprintV1): { bp: BlueprintV1; repairs: string[] } {
  return sanitizeNegatives(bp);
}
