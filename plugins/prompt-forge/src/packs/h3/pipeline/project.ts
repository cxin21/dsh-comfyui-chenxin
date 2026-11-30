/**
 * h3 方言投影器（spec §8.1）：BlueprintV1 → H3ShotsInput，确定性纯函数（非 LLM）。
 * - §8.1 IR→H3 映射表
 * - §5.2-3 负向三档：H3 无 native negative → soft 正向改写进 what 末句 + advisory；hard → throw
 * - §5.2-5 角色引用：Shot.who(角色 id) → <Subject N>（按 core.characters 顺序编号）；continuity_lock
 *   角色锚点强制注入每个涉及镜头的 what 首句（防漂移）
 *
 * 本文件属于 h3 pack：只被 h3 的管线与 prompt-author 的 h3 分支调用。
 * 通用件（hard 拒绝 / advisory 状态 / subjectLabelsOf 等）在 kernel，不得在此重复实现。
 *
 * what 组装（计划 Task 8 Step 3）：锚点首句 + beat/景别/运镜 + 动作 + soft 负向改写末句。
 * overall_soundscape / non_diegetic_music 由 compileH3 从 shots[].ambient / shots[].music 派生，
 * 故投影器只需映射 audio_focus→ambient、music→music。
 */
import type { BlueprintV1 } from '../../../kernel/store/blueprint-schema.js';
import type { H3ShotsInput, H3Shot } from '../dialect/h3-shots.js';
import { max_shots, MIN_DURATION_SECONDS, MAX_DURATION_SECONDS } from '../dialect/h3-shots.js';
import { getDialectPackage } from '../../../kernel/dialect/package.js';
import {
  BlueprintHardNegativeError,
  resetProjectAdvisories,
  pushProjectAdvisory,
} from '../../../kernel/store/blueprint-advisories.js';
import { subjectLabelsOf, softRewriteOf, continuityAnchorsOf } from '../../../kernel/store/blueprint-helpers.js';
import { sanitizeNegatives } from '../../../kernel/store/blueprint-preflight.js';

export function projectToH3(bp: BlueprintV1): H3ShotsInput {
  resetProjectAdvisories();
  const hard = (bp.core.negative ?? []).find((n) => n.severity === 'hard');
  if (hard) throw new BlueprintHardNegativeError(hard.target);

  const video = bp.media_layer.video;
  const labels = subjectLabelsOf(bp);
  const softNegatives = (bp.core.negative ?? []).filter((n) => n.severity === 'soft');
  for (const n of softNegatives) {
    pushProjectAdvisory(`soft_negative_rewritten:${n.attribute ?? n.target}`);
  }

  const duration_seconds =
    video?.total_duration_seconds ?? (video?.shots ?? []).reduce((sum, s) => sum + (s.duration_seconds ?? 0), 0) ?? 0;

  const shots: H3Shot[] = (video?.shots ?? []).map((shot) => {
    const anchors = continuityAnchorsOf(bp, shot.who).join('，');
    const who =
      (shot.who ?? []).length > 0
        ? (shot.who ?? []).map((id) => (labels.has(id) ? `<Subject ${labels.get(id)}>` : id)).join('，')
        : undefined;
    const beatPart = [shot.beat, shot.shot_size, shot.camera].filter(Boolean).join('，');
    let what = [
      anchors,
      beatPart,
      bp.core.scene?.lighting,
      shot.action,
      bp.core.emotion,
      bp.core.style?.base,
      bp.core.style?.theme,
    ]
      .filter(Boolean)
      .join('，');
    for (const n of softNegatives) {
      what = `${what}，${softRewriteOf(n)}`;
    }
    if (!what) what = shot.beat;
    return {
      what,
      ...(who !== undefined ? { who } : {}),
      ...(shot.audio_focus && shot.audio_focus.trim() ? { ambient: shot.audio_focus } : {}),
      ...(shot.music && shot.music.trim() ? { music: shot.music } : {}),
      ...(shot.dialogue != null ? { dialogue: shot.dialogue } : {}),
    };
  });

  const globalAudio = video?.audio;
  if (globalAudio && globalAudio.trim()) {
    if (shots.length > 0) {
      const first = shots[0];
      first.ambient = first.ambient && first.ambient.trim() ? `${first.ambient}；${globalAudio}` : globalAudio;
    } else {
      pushProjectAdvisory('audio_dropped:no_shots');
    }
  }

  return { duration_seconds, shots };
}

/**
 * §11 Level 1 确定性预修（零 LLM）：投影前用方言包约束合法化蓝图。
 * - 形状净化（kernel sanitizeNegatives）→ 非法负向条目丢弃并留痕
 * - total_duration_seconds 越界 → 取最近合法值并记 repair
 * - shots 数超 max_shots → 记录建议（合并分镜/加时长），不自动改结构
 */
export function preflightRepairH3(bp: BlueprintV1): { bp: BlueprintV1; repairs: string[] } {
  const sanitized = sanitizeNegatives(bp);
  if (sanitized.repairs.length > 0) return sanitized;
  if (bp.media !== 'video' || !bp.media_layer.video) return { bp, repairs: [] };
  const out: BlueprintV1 = structuredClone(bp);
  const video = out.media_layer.video!;
  const pkg = getDialectPackage('h3');
  const [minD, maxD] = pkg?.capabilities?.duration_range ?? [MIN_DURATION_SECONDS, MAX_DURATION_SECONDS];
  const total = video.total_duration_seconds;
  const repairs: string[] = [];
  if (total != null && !(minD <= total && total <= maxD)) {
    const clamped = Math.min(maxD, Math.max(minD, total));
    video.total_duration_seconds = clamped;
    repairs.push(`duration_${total}→${clamped}`);
  }
  const effective = video.total_duration_seconds ?? maxD;
  const cap = max_shots(effective);
  if (video.shots.length > cap) {
    repairs.push(`shots_${video.shots.length}>max_${cap}:merge_shots_or_extend_duration`);
  }
  return { bp: out, repairs };
}
