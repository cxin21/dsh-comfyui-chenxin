import { describe, expect, it } from 'vitest'
import { orchestrateDirecting, type DirectingDeps } from '../../../src/packs/h3/pipeline/index.js'
import type { ScriptIr } from '../../../src/packs/h3/dialect/ir-schema.js'

// 2026-11-30 实测缺陷回归：非首 Beat 的四通道被 LLM 写在 beat 级、镜级全缺时，
// G-schema/G-handoff 会连发 critical，而 REPAIRABLE_KEYS 不含 continuity_handoff，
// 修复器补出来的镜级对象会在 pickRepairable 被丢弃 —— 6 轮 repair 全空转。
// 修法 = S2 归一化阶段做确定性下移（只搬运 beat 级已写下的原文）。

const SCRIPT_IR: ScriptIr = {
  characters: [{ id: 'S1', name: '少女', appearance_lock: 'short hair', wardrobe: 'cloak', notes: '' }] as ScriptIr['characters'],
  locations: [{ id: 'L1', name: 'forest', spatial_landmarks: 'moss tree' }],
  props: [],
  info_cuts: [{ beat_hint: 'B01', change: 'she appears' }],
}

const BEAT_HANDOFF = {
  positions: '画面偏右三分之一，面部朝镜头左前方',
  emotion: '戒备转松',
  props: '无手持道具',
  audio: '林间微风与远处鸟鸣',
}

const SHOT_TAIL = {
  purpose_tag: 'develop' as const,
  duration_seconds: 2,
  stage: 't2va' as const,
  who: 'S1',
  shot_size: '特写',
  camera: '固定机位',
  transition: '硬切',
  technique: null,
  tags: [] as string[],
  sound: '',
  action: '她抬眼。',
  micro: '耳尖轻抖。',
  carry: '笑意未散。',
  ambient: '林间微风',
  music: '',
  dialogue: undefined,
  shot_intent: { new_information: '她认出对方', narrative_subject: '她的表情', contains_reaction: true },
  reference_plan: [] as never[],
  direction: {
    performance: '抬眼',
    staging: '偏右三分之一',
    cinematography: '固定',
    dialogue: null,
    micro_performance: '耳尖轻抖',
  },
}

const BEATS = [
  {
    id: 'B01',
    purpose: 'establish',
    creative_intent: { state_before: '静', trigger: '她进入画面', state_after: '警觉', audience_takeaway: '她在等人' },
    location_id: 'L1',
    character_ids: ['S1'],
    shots: [
      {
        ...SHOT_TAIL,
        id: 'B01-S1',
        what: '森林空地全景，她站在中央。',
        continuity_handoff: { positions: '画面中央', emotion: '警觉', props: '无道具', audio: '林间微风' },
      },
    ],
  },
  {
    id: 'B02',
    purpose: 'develop',
    creative_intent: { state_before: '警觉', trigger: '看见来人', state_after: '松弛', audience_takeaway: '她放下戒心' },
    location_id: 'L1',
    character_ids: ['S1'],
    // 缺陷形态：四通道只写在 beat 级，两镜都没有镜级 continuity_handoff
    continuity_handoff: BEAT_HANDOFF,
    shots: [
      { ...SHOT_TAIL, id: 'B02-S1', what: '她偏头看向画外。' },
      { ...SHOT_TAIL, id: 'B02-S2', what: '她笑开，眼成月牙。' },
    ],
  },
]

function deps(overrides?: Partial<DirectingDeps>): DirectingDeps {
  return {
    scriptAnalystRunner: async () => JSON.stringify(SCRIPT_IR),
    beatDirectorRunner: async () => JSON.stringify({ beats: BEATS }),
    shotWriterRunner: async () =>
      JSON.stringify({
        shots: [{ what: 'shot', who: null, duration: 2, camera: '固定', action: '', micro: '', carry: '', ambient: '', dialogue: undefined }],
      }),
    auditorRunner: async () => JSON.stringify({ verdict: 'pass', findings: [] }),
    repairerRunner: async () => JSON.stringify({ shots: [{ what: 'shot', who: null, duration: 2, camera: '固定', action: '', micro: '', carry: '', ambient: '', dialogue: undefined }] }),
    ...overrides,
  }
}

describe('h3 S2 continuity_handoff 下移（2026-11-30 实测缺陷）', () => {
  it('beat 级四通道齐全时，下移给同 Beat 内缺镜级的每个 shot', async () => {
    const r = await orchestrateDirecting({ script: '森林里她等一个人' }, deps())
    const b02 = r.storyboard.beats.find((b) => b.id === 'B02')!
    for (const shot of b02.shots) {
      const h = (shot as unknown as Record<string, unknown>).continuity_handoff as Record<string, string>
      expect(h.positions).toBe(BEAT_HANDOFF.positions)
      expect(h.emotion).toBe(BEAT_HANDOFF.emotion)
      expect(h.props).toBe(BEAT_HANDOFF.props)
      expect(h.audio).toBe(BEAT_HANDOFF.audio)
    }
    expect(r.advisories.some((a) => a.startsWith('s2_handoff_projected:B02-S1,B02-S2'))).toBe(true)
  })

  it('下移之后不再产生 continuity_handoff 缺失类 critical', async () => {
    const r = await orchestrateDirecting({ script: '森林里她等一个人' }, deps())
    const handoffGates = r.gates.filter(
      (g) => (g.rule === 'G-handoff' || g.rule === 'G-schema') && /continuity_handoff/.test(g.detail) && /缺失/.test(g.detail),
    )
    expect(handoffGates).toHaveLength(0)
  })

  it('首 Beat 不做下移（G-handoff 本就跳过 B01）', async () => {
    const r = await orchestrateDirecting({ script: '森林里她等一个人' }, deps())
    const b01 = r.storyboard.beats.find((b) => b.id === 'B01')!
    const h = (b01.shots[0] as unknown as Record<string, unknown>).continuity_handoff as Record<string, string>
    expect(h.positions).toBe('画面中央')
    // 只认投影 advisory：B01-S1 仍可能出现在 s2_field_coerced 等其它归一化记录里
    expect(r.advisories.filter((a) => a.startsWith('s2_handoff_projected')).some((a) => a.includes('B01-S1'))).toBe(false)
  })

  it('镜级已有完整 handoff 时不覆盖（保留镜级原文）', async () => {
    const own = { positions: '镜级自己的位置', emotion: '镜级情绪', props: '镜级道具', audio: '镜级声音' }
    const beatsWithOwn = BEATS.map((b) =>
      b.id === 'B02' ? { ...b, shots: [{ ...b.shots[0], continuity_handoff: own }, b.shots[1]] } : b,
    )
    const r = await orchestrateDirecting(
      { script: '森林里她等一个人' },
      deps({ beatDirectorRunner: async () => JSON.stringify({ beats: beatsWithOwn }) }),
    )
    const b02 = r.storyboard.beats.find((b) => b.id === 'B02')!
    const first = (b02.shots[0] as unknown as Record<string, unknown>).continuity_handoff as Record<string, string>
    expect(first.positions).toBe(own.positions)
    expect(r.advisories.some((a) => a) && true).toBe(true)
  })

  it('beat 级四通道不齐时不下移（不合成缺项文案）', async () => {
    const partial = { positions: '偏右三分之一', emotion: '', props: '', audio: '' }
    const beatsPartial = BEATS.map((b) => (b.id === 'B02' ? { ...b, continuity_handoff: partial } : b))
    const r = await orchestrateDirecting(
      { script: '森林里她等一个人' },
      deps({ beatDirectorRunner: async () => JSON.stringify({ beats: beatsPartial }) }),
    )
    const b02 = r.storyboard.beats.find((b) => b.id === 'B02')!
    const h = (b02.shots[0] as unknown as Record<string, unknown>).continuity_handoff
    expect(h).toBeUndefined()
    expect(r.advisories.some((a) => a.startsWith('s2_handoff_projected'))).toBe(false)
  })
})
