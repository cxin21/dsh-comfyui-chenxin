import { describe, expect, it } from 'vitest'
import {
  SCRIPT_ANALYST_PERSONA,
  buildScriptAnalystPrompt,
  parseScriptIrOutput,
  BEAT_DIRECTOR_PERSONA,
  buildBeatDirectorPrompt,
  parseBeatDirectorOutput,
  SHOT_WRITER_PERSONA,
  buildShotWriterPrompt,
  parseShotWriterOutput,
  CONTINUITY_AUDITOR_PERSONA,
  buildContinuityAuditorPrompt,
  parseContinuityAuditorOutput,
  CONTINUITY_VERDICT_ALIASES,
  REPAIRER_PERSONA,
  buildRepairerPrompt,
  parseRepairerOutput,
} from '../../../src/packs/h3/agents/prompts.js'
import { buildGoodIr } from './ir-schema.test.js'

describe('五槽位 persona 存在性与关键纪律（spec §5）', () => {
  it('S1 剧本分析：台词原文不改写 + appearance_lock', () => {
    expect(SCRIPT_ANALYST_PERSONA).toContain('台词原文')
    expect(SCRIPT_ANALYST_PERSONA).toContain('appearance_lock')
    expect(SCRIPT_ANALYST_PERSONA).toContain('不得暗改剧情')
  })
  it('S2 Beat 导演：双锚点 + WenWu 引擎 + stage 路由，无未授权工具承诺', () => {
    expect(BEAT_DIRECTOR_PERSONA).not.toContain('你有一个工具：catalog_search')
    expect(BEAT_DIRECTOR_PERSONA).toContain('符合 output_contract')
    expect(BEAT_DIRECTOR_PERSONA).toContain('双锚点')
    expect(BEAT_DIRECTOR_PERSONA).toContain('叙事温度')
    expect(BEAT_DIRECTOR_PERSONA).toContain('stage')
    expect(BEAT_DIRECTOR_PERSONA).toContain('分类按镜头叙事功能')
    expect(BEAT_DIRECTOR_PERSONA).toContain('单一连续镜头建立人物/环境可标 establish')
    expect(BEAT_DIRECTOR_PERSONA).toContain('不得用抽象情绪词')
  })
  it('S3 成文：编译职位 + 官方对白契约 + 运镜三维，无未授权工具承诺', () => {
    expect(SHOT_WRITER_PERSONA).not.toContain('你有一个工具：catalog_search')
    expect(SHOT_WRITER_PERSONA).toContain('符合 output_contract')
    expect(SHOT_WRITER_PERSONA).toContain('编译职位')
    expect(SHOT_WRITER_PERSONA).toContain('says in an off-screen voiceover')
    expect(SHOT_WRITER_PERSONA).toContain('<scenetrans>')
    expect(SHOT_WRITER_PERSONA).toContain('<cutoff>')
    expect(SHOT_WRITER_PERSONA).toContain('amplitude')
    expect(SHOT_WRITER_PERSONA).toContain('镜头脉冲')
  })
  it('S4 审计：QC 八维 + P0/P1/P2 + 审片顺序，无未授权工具承诺', () => {
    expect(CONTINUITY_AUDITOR_PERSONA).not.toContain('你有一个工具：catalog_search')
    expect(CONTINUITY_AUDITOR_PERSONA).toContain('符合 output_contract')
    expect(CONTINUITY_AUDITOR_PERSONA).toContain('Story')
    expect(CONTINUITY_AUDITOR_PERSONA).toContain('Rhythm')
    expect(CONTINUITY_AUDITOR_PERSONA).toContain('P0')
    expect(CONTINUITY_AUDITOR_PERSONA).toContain('先完整看一遍')
  })
  it('S5 修复：最小返工路由 + 保护表演 + 两次同类失败，无未授权工具承诺', () => {
    expect(REPAIRER_PERSONA).not.toContain('你有一个工具：catalog_search')
    expect(REPAIRER_PERSONA).toContain('符合 output_contract')
    expect(REPAIRER_PERSONA).toContain('最小返工')
    expect(REPAIRER_PERSONA).toContain('保护好表演')
    expect(REPAIRER_PERSONA).toContain('两次同类失败')
  })
})

describe('buildXxxPrompt 分区模板（统一格式）', () => {
  const ir = buildGoodIr()
  it('S1: 剧本文本进数据块', () => {
    const p = buildScriptAnalystPrompt('深夜，她在街角点燃了一支烟。')
    expect(p).toContain('<task_persona>')
    expect(p).toContain('深夜')
    expect(p).toContain('<output_contract>')
  })
  it('S2: ScriptIR 进数据块 + 无 catalog_search 工具承诺', () => {
    const p = buildBeatDirectorPrompt({
      characters: [{ id: 'S1', name: '御姐', appearance_lock: 'tall' }],
      locations: [{ id: 'L1', name: 'street', spatial_landmarks: 'neon' }],
      props: [],
      info_cuts: [{ beat_hint: 'B01', change: 'she appears' }],
    })
    expect(p).toContain('<blueprint_v1>')
    expect(p).not.toContain('你有一个工具：catalog_search')
    expect(p).toContain('output_contract')
  })
  it('S3: Beat 方案进数据块，无 catalog_search 工具承诺', () => {
    const p = buildShotWriterPrompt(ir.beats[0], ir.characters, ir.locations)
    expect(p).toContain('<blueprint_v1>')
    expect(p).not.toContain('你有一个工具：catalog_search')
    expect(p).toContain('output_contract')
  })
  it('S4: 机检门与蓝图分开输入，不要求未渲染视频的 response', () => {
    const p = buildContinuityAuditorPrompt(ir, ['G-duration(important): test'])
    expect(p).toContain('<machine_gates>')
    expect(p).toContain('G-duration')
    expect(p).not.toContain('<response>')
    expect(p).toContain('没有实际成片画面、音轨或渲染结果')
  })
  it('S5: 违规清单进数据块', () => {
    const p = buildRepairerPrompt(ir.beats[0].shots[0], ['G-dialogue-official(critical): test'], ['[major] fix this'])
    expect(p).toContain('<violations>')
    expect(p).toContain('G-dialogue-official')
    expect(p).toContain('purpose_tag')
    expect(p).toContain('不得为了绕过时长门而换标签')
  })
})

describe('parse 函数契约校验', () => {
  it('S1 parseScriptIrOutput: 合法 ScriptIR 解析', () => {
    const r = parseScriptIrOutput(JSON.stringify({
      characters: [{ id: 'S1', name: 'n', appearance_lock: 'a' }],
      locations: [{ id: 'L1', name: 'l', spatial_landmarks: 'x' }],
      props: [],
      info_cuts: [],
    }))
    expect(r.characters).toHaveLength(1)
  })
  it('S2 parseBeatDirectorOutput: 返回 beats + meta/props 契约（R8/R9）', () => {
    const r = parseBeatDirectorOutput(JSON.stringify({
      beats: [{ id: 'B01', purpose: 'p', creative_intent: { state_before: 'a', trigger: 'b', state_after: 'c', audience_takeaway: 'd' }, location_id: 'L1', character_ids: ['S1'], shots: [] }],
      meta: { climax_segment: 'B01', sound_events: ['1 开场基底 底噪'] },
      props: [{ id: 'P1', name: 'phone', state_by_beat: { B01: '黑屏→亮屏→黑屏' } }],
    }))
    expect(r.beats).toHaveLength(1)
    expect(r.beats[0].id).toBe('B01')
    expect(r.meta?.climax_segment).toBe('B01')
    expect(r.props?.[0].state_by_beat.B01).toContain('→')
    const bare = parseBeatDirectorOutput(JSON.stringify({ beats: [] }))
    expect(bare.beats).toEqual([])
    expect(bare.meta).toBeUndefined()
  })
  it('S2 归一化（#48）：purpose_tag 别名映射，未知值原样保留', () => {
    const r = parseBeatDirectorOutput(JSON.stringify({
      beats: [{ id: 'B01', shots: [
        { id: 'B01-S1', purpose_tag: 'develop' },
        { id: 'B01-S2', purpose_tag: 'turn' },
        { id: 'B01-S3', purpose_tag: 'reveal' },
        { id: 'B01-S4', purpose_tag: 'totally_bogus' },
      ] }],
    }))
    expect(r.beats[0].shots?.[0].purpose_tag).toBe('mixed')
    expect(r.beats[0].shots?.[1].purpose_tag).toBe('reaction')
    expect(r.beats[0].shots?.[2].purpose_tag).toBe('reaction')
    expect(r.beats[0].shots?.[3].purpose_tag).toBe('totally_bogus')
    expect(r.normalizations?.some((n) => n.includes('purpose_tag'))).toBe(true)
  })
  it('S2 归一化（#52）：who 缺失时从 shot_intent.narrative_subject 派生，不编造', () => {
    const r = parseBeatDirectorOutput(JSON.stringify({
      beats: [{ id: 'B01', shots: [
        { id: 'B01-S1', purpose_tag: 'establish', shot_intent: { narrative_subject: 'S1', new_information: 'x', contains_reaction: false } },
        { id: 'B01-S2', purpose_tag: 'reaction', who: 'L1', shot_intent: { narrative_subject: 'S2', new_information: 'y', contains_reaction: true } },
        { id: 'B01-S3', purpose_tag: 'insert' }, // 无 narrative_subject → who 仍缺，不编造
      ] }],
    }))
    expect(r.beats[0].shots?.[0].who).toBe('S1')
    expect(r.beats[0].shots?.[1].who).toBe('L1') // 已有 who 不被覆盖
    expect(r.beats[0].shots?.[2].who).toBeUndefined()
    expect(r.normalizations?.some((n) => n.includes('who←shot_intent.narrative_subject'))).toBe(true)
  })
  it('S2 归一化（#48）：color_ids 三种错形态折回 {S1:color}', () => {
    // ① 自由文本
    const text = parseBeatDirectorOutput(JSON.stringify({
      beats: [], meta: { audiovisual_signature: { color_ids: 'S1 #8FA3B0, S2 琥珀色' } },
    }))
    expect((text.meta?.audiovisual_signature as Record<string, unknown>).color_ids).toEqual({ S1: '#8FA3B0', S2: '琥珀色' })
    // ② 对象数组
    const arr = parseBeatDirectorOutput(JSON.stringify({
      beats: [], meta: { audiovisual_signature: { color_ids: [{ id: 'S1', hex: '#8FA3B0' }, { id: 'S2', hex: '#D98E00' }] } },
    }))
    expect((arr.meta?.audiovisual_signature as Record<string, unknown>).color_ids).toEqual({ S1: '#8FA3B0', S2: '#D98E00' })
    // ③ 键为 S1 值为对象
    const obj = parseBeatDirectorOutput(JSON.stringify({
      beats: [], meta: { audiovisual_signature: { color_ids: { S1: { hex: '#8FA3B0', note: '冷蓝' } } } },
    }))
    expect((obj.meta?.audiovisual_signature as Record<string, unknown>).color_ids).toEqual({ S1: '#8FA3B0' })
  })
  it('S2 归一化（#48）：提不出色值不伪造，原样留给门', () => {
    const r = parseBeatDirectorOutput(JSON.stringify({
      beats: [], meta: { audiovisual_signature: { color_ids: '没有角色色号' } },
    }))
    expect((r.meta?.audiovisual_signature as Record<string, unknown>).color_ids).toBe('没有角色色号')
    expect(r.normalizations).toBeUndefined()
  })
  it('S3 parseShotWriterOutput: 返回 H3Shot 兼容字段', () => {
    const r = parseShotWriterOutput(JSON.stringify({ shots: [{ what: 'x', who: 'S1' }] }))
    expect(r[0].what).toBe('x')
  })
  it('S4 parseContinuityAuditorOutput: 显式 verdict aliases normalize by table', () => {
    for (const [alias, expected] of Object.entries(CONTINUITY_VERDICT_ALIASES)) {
      const r = parseContinuityAuditorOutput(JSON.stringify({ verdict: alias, findings: [] }))
      expect(r.verdict, alias).toBe(expected)
    }
    for (const [alias, expected] of [['NEEDS-REVISION', 'needs_revision'], [' Revision Needed ', 'needs_revision'], ['APPROVED', 'pass']] as const) {
      const r = parseContinuityAuditorOutput(JSON.stringify({ verdict: alias, findings: [] }))
      expect(r.verdict, alias).toBe(expected)
    }
    expect(() => parseContinuityAuditorOutput(JSON.stringify({ verdict: 'maybe', findings: [] }))).toThrow(/verdict 必须为 pass\|needs_revision/)
  })
  it('S5 parseRepairerOutput: 复用 H3Shot 契约', () => {
    const r = parseRepairerOutput(JSON.stringify({ what: 'fixed', who: 'S1' }))
    expect(r.what).toBe('fixed')
  })
})
