import { describe, expect, it } from 'vitest'
import { orchestrateDirecting, type DirectingDeps } from '../../../src/packs/h3/pipeline/index.js'
import { checkDirectingIr } from '../../../src/packs/h3/audit/continuity.js'
import type { ScriptIr } from '../../../src/packs/h3/dialect/ir-schema.js'
import { CallerCancelledError } from '../../../src/kernel/llm/cancel.js'

const SCRIPT_IR: ScriptIr = {
  characters: [{ id: 'S1', name: '御姐', appearance_lock: 'tall', wardrobe: 'bodysuit', notes: '' }] as ScriptIr['characters'],
  locations: [{ id: 'L1', name: 'street', spatial_landmarks: 'neon gate' }],
  props: [],
  info_cuts: [{ beat_hint: 'B01', change: 'she appears' }],
}

const SCRIPT_ANALYST_OUT = JSON.stringify(SCRIPT_IR)

const BEATS = [
  {
    id: 'B01', purpose: 'establish',
    creative_intent: { state_before: 'calm', trigger: 'she enters', state_after: 'alert', audience_takeaway: 'she is dangerous' },
    location_id: 'L1', character_ids: ['S1'],
    shots: [
      {
        id: 'B01-S1', purpose_tag: 'establish' as const, duration_seconds: 4, stage: 't2va' as const,
        what: 'Wide establishing shot of the neon street with her standing in the center.',
        who: 'S1', shot_size: '全景', camera: '广角·慢推', transition: '硬切', technique: null,
        tags: [], sound: 'city hum with distant traffic',
        action: 'She stands and surveys the street.', micro: 'Her fingers tighten on her coat.',
        carry: 'Her gaze settles toward camera.', ambient: 'city hum with distant traffic',
        music: '', dialogue: undefined,
        shot_intent: { new_information: 'she appears on the street', narrative_subject: 'her presence', contains_reaction: false },
        reference_plan: [] as never[],
        direction: { performance: 'stands tall', staging: 'center of frame', cinematography: 'wide push', dialogue: null, micro_performance: 'breath steady' },
        continuity_handoff: { positions: 'center of frame', emotion: 'composed', props: 'no props in hand', audio: 'city hum' },
      },
    ],
  },
]

const BEAT_DIRECTOR_OUT = JSON.stringify({ beats: BEATS })

const SHOT_WRITER_OUT = JSON.stringify({
  shots: [{ what: 'wide shot', who: null, duration: 5, camera: 'wide push in', action: '', micro: '', carry: '', ambient: 'city hum', dialogue: undefined }],
})

const PASS_AUDITOR = JSON.stringify({ verdict: 'pass', findings: [] })

function baseDeps(overrides?: Partial<DirectingDeps>): DirectingDeps {
  return {
    scriptAnalystRunner: async () => SCRIPT_ANALYST_OUT,
    beatDirectorRunner: async () => BEAT_DIRECTOR_OUT,
    shotWriterRunner: async () => SHOT_WRITER_OUT,
    auditorRunner: async () => PASS_AUDITOR,
    repairerRunner: async () => SHOT_WRITER_OUT,
    ...overrides,
  }
}

describe('orchestrateDirecting（spec §3/§7/§8）', () => {
  it('happy path: S1→S2→S3→S4 pass → completed, quality=passed', async () => {
    const r = await orchestrateDirecting({ script: '深夜剧本' }, baseDeps())
    expect(r.ok).toBe(true)
    expect(r.status).toBe('completed')
    expect(r.quality).toBe('passed')
    expect(r.corrections).toBe(0)
    expect(r.storyboard.beats).toHaveLength(1)
  })

  it('将用户原始制作约束传给 S2，避免 ScriptIR 丢失时长/画幅/单镜要求', async () => {
    const sourceRequest = 'Exactly one continuous 4-second T2VA establishing shot in 16:9; do not split into multiple Beats.'
    let beatDirectorPrompt = ''
    const result = await orchestrateDirecting(
      { script: sourceRequest, stage: 't2va' },
      baseDeps({ beatDirectorRunner: async (taskText) => { beatDirectorPrompt = taskText; return BEAT_DIRECTOR_OUT } }),
    )
    expect(result.ok).toBe(true)
    expect(beatDirectorPrompt).toContain(sourceRequest)
    expect(beatDirectorPrompt).toContain('明确的时长、画幅、镜数和单镜头约束')
  })

  it('S1 失败 → fail-fast 显式错误', async () => {
    await expect(
      orchestrateDirecting({ script: 'x' }, baseDeps({ scriptAnalystRunner: async () => { throw new Error('LLM down') } })),
    ).rejects.toThrow('LLM down')
  })

  it('S3 单镜失败 → prompt:null 不阻塞其他镜', async () => {
    let call = 0
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        beatDirectorRunner: async () =>
          JSON.stringify({ beats: [...BEATS, ...BEATS].map((b, i) => ({ ...b, id: `B0${i + 1}`, shots: b.shots.map((s) => ({ ...s, id: `B0${i + 1}-S1` })) })) }),
        shotWriterRunner: async () => { call++; if (call === 1) throw new Error('writer fail'); return SHOT_WRITER_OUT },
      }),
    )
    expect(r.ok).toBe(true) // 部分产出仍 ok（修复未耗尽）
    expect(r.quality).toBe('degraded') // S3 失败 → degraded
    expect(r.advisories.some((a) => a.startsWith('shot_writer_failed'))).toBe(true)
    expect(r.storyboard.beats).toHaveLength(2) // 链路未被单镜失败阻塞
  })

  it('S4 降级（auditor 故障）→ 仅机器门', async () => {
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({ auditorRunner: async () => { throw new Error('audit down') } }),
    )
    expect(r.ok).toBe(true)
    expect(r.advisories.some((a) => a.startsWith('auditor_skipped'))).toBe(true)
  })

  it('await_user_approval → status=awaiting_approval（S2 后挂起）', async () => {
    const r = await orchestrateDirecting({ script: 'x', awaitUserApproval: true }, baseDeps())
    expect(r.status).toBe('awaiting_approval')
    expect(r.storyboard.beats.length).toBeGreaterThan(0)
  })

  it('R2（spec §6.1②）：characters[].id 注入 speaker ID——双角色跨镜稳定', async () => {
    let calls = 0
    const twoCharScriptIr: ScriptIr = {
      characters: [
        { id: 'S1', name: '御姐', appearance_lock: 'tall', wardrobe: 'bodysuit', notes: '' },
        { id: 'S2', name: '侦探', appearance_lock: 'trench coat', wardrobe: 'coat', notes: '' },
      ],
      locations: [{ id: 'L1', name: 'street', spatial_landmarks: 'neon gate' }],
      props: [],
      info_cuts: [{ beat_hint: 'B01', change: 'x' }],
    }
    const mkDialogueBeat = (id: string, speakerId: string, name: string, line: string) => ({
      id,
      purpose: 'exchange',
      creative_intent: { state_before: 'a', trigger: 'b', state_after: 'c', audience_takeaway: 'd' },
      location_id: 'L1',
      character_ids: [speakerId],
      shots: [{
        id: `${id}-S1`, purpose_tag: 'dialogue' as const, duration_seconds: 4, stage: 't2va' as const,
        what: `${name} speaks.`, who: speakerId, shot_size: '中近景', camera: '平视·静止',
        tags: [], sound: 'voice', route_reason: 'text only',
        shot_intent: { new_information: 'line lands', narrative_subject: 'line', contains_reaction: true },
        reference_plan: [] as never[],
        direction: { performance: 'p', staging: 's', cinematography: 'c', dialogue: { speaker_id: speakerId, line, addressee_id: null }, micro_performance: 'm' },
        continuity_handoff: { positions: 'center', emotion: 'calm', props: 'none', audio: 'voice' },
      }],
    })
    const r = await orchestrateDirecting(
      { script: '她低声说，要走了。他回答，走吧。' },
      baseDeps({
        scriptAnalystRunner: async () => JSON.stringify(twoCharScriptIr),
        beatDirectorRunner: async () =>
          JSON.stringify({ beats: [mkDialogueBeat('B01', 'S1', '御姐', '要走了。'), mkDialogueBeat('B02', 'S2', '侦探', '走吧。')] }),
        shotWriterRunner: async () => {
          calls++
          return calls === 1
            ? JSON.stringify({ shots: [{ what: 'speaks', duration: 4, dialogue: { text: '要走了。', language: '中文' } }] })
            : JSON.stringify({ shots: [{ what: 'replies', duration: 4, dialogue: { text: '走吧。', language: '中文' } }] })
        },
      }),
    )
    expect(r.ok).toBe(true)
    const texts = r.storyboard.beats.flatMap((b) => b.shots).map((s) => s.prompt?.text ?? '')
    expect(texts[0]).toContain('御姐 (S1) says:')
    expect(texts[1]).toContain('侦探 (S2) says:')
    expect(texts[1]).not.toContain('(S1)')
  })

  it('R3（spec §4 Δ3）：reference_plan 绑定编译——ref2va 主体声明非空', async () => {
    const r = await orchestrateDirecting(
      { script: 'x', references: [{ who: '御姐', image: 'test-fixture/person-reference.png', width: 640, height: 480 }] },
      baseDeps({
        beatDirectorRunner: async () =>
          JSON.stringify({ beats: [dBeatRef('B01')] }),
        shotWriterRunner: async () =>
          JSON.stringify({ shots: [{ what: 'She turns toward camera.', who: '御姐', duration: 4 }] }),
      }),
    )
    expect(r.ok).toBe(true)
    const text = r.storyboard.beats[0].shots[0].prompt?.text ?? ''
    expect(text).toContain('subject_definitions:')
    expect(text).toContain('<Subject 1> is <Picture 1> depicting 御姐: tall. Preserve the visible appearance exactly as shown in <Picture 1>.')
    const retention = text.split('retention_analysis: ')[1]?.split('detailed_description:')[0] ?? ''
    const detailed = text.split('detailed_description: ')[1]?.split('overall_soundscape:')[0] ?? ''
    expect(retention).not.toContain('<Picture 1>') // Picture is a source in subject_definitions, not a frame/composition anchor
    expect(detailed).not.toContain('<Picture 1>')
    expect(text).toContain('tall') // appearance_lock 注入主体描述
    expect(r.storyboard.beats[0].shots[0].reference_plan[0].target).toBe('S1')
  })

  it('D3: caller video/audio references are compiled, and missing role bindings remain critical', async () => {
    const withMedia = await orchestrateDirecting(
      { script: 'x', references: [
        { who: '御姐', image: 'test-fixture/person-reference.png', width: 640, height: 480 },
        { kind: 'video', label: 'street-clip', path: 'test-fixture/street-reference.mp4', duration_seconds: 4 },
        { kind: 'audio', label: 'city-bed', path: 'test-fixture/city-reference.wav', duration_seconds: 10 },
      ] },
      baseDeps({ beatDirectorRunner: async () => JSON.stringify({ beats: [
        { ...dBeatRef('B01'), shots: [{ ...dBeatRef('B01').shots[0], reference_plan: [
          { role: 'identity_subject', target: 'S1', h3_label: 'Subject 1' },
          { role: 'motion_video', target: 'street-clip', h3_label: 'Video 1' },
          { role: 'audio_reference', target: 'city-bed', h3_label: 'Audio 1' },
        ] }] },
      ] }) }),
    )
    expect(withMedia.ok).toBe(true)
    expect(withMedia.storyboard.beats[0].shots[0].prompt?.text).toContain('<Video 1> is the whole-video structure, editing, or continuation reference for street-clip')
    expect(withMedia.storyboard.beats[0].shots[0].prompt?.text).toContain('<Audio 1> is the explicit source audio/signal reference only for city-bed')

    const missing = await orchestrateDirecting({ script: 'x', stage: 'ref2va' }, baseDeps({
      beatDirectorRunner: async () => JSON.stringify({ beats: [dBeatRef('B01')] }),
    }))
    expect(missing.ok).toBe(false)
    expect(missing.gates.some((gate) => gate.rule === 'G-reference-binding' && gate.severity === 'critical')).toBe(true)
    expect(missing.advisories.some((advisory) => advisory.startsWith('reference_unbound:'))).toBe(true)
  })

  it('text-only T2VA defaults to no references even when S2 proposes Ref2VA bindings', async () => {
    const routedAsRef2va = JSON.parse(BEAT_DIRECTOR_OUT) as { beats: Array<{ shots: Array<Record<string, unknown>> }> }
    routedAsRef2va.beats[0]!.shots[0]!.stage = 'ref2va'
    routedAsRef2va.beats[0]!.shots[0]!.reference_plan = [
      { role: 'identity_subject', target: 'S1', h3_label: 'Subject 1' },
    ]

    const result = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({ beatDirectorRunner: async () => JSON.stringify(routedAsRef2va) }),
    )

    const shot = result.storyboard.beats[0]!.shots[0]!
    expect(shot.stage).toBe('t2va')
    expect(shot.reference_plan).toEqual([])
    expect(shot.route_reason).toContain('Text-to-video requested')
    expect(result.gates.some((gate) => gate.rule === 'G-reference-binding')).toBe(false)
    expect(result.gates.some((gate) => gate.rule === 'ref2va:missing_picture_references')).toBe(false)
    expect(result.advisories).toContain('s2_reference_plan_cleared_for_t2va:1')
    expect(result.ok).toBe(true)
  })

  it('R8/R9（spec §4 meta + §5 道具三态）：S2 meta/props 合并进 DirectingIR', async () => {
    const r = await orchestrateDirecting(
      { script: 'x', references: [{ who: '御姐', image: 'test-fixture/person-reference.png', width: 640, height: 480 }] },
      baseDeps({
        beatDirectorRunner: async () =>
          JSON.stringify({
            beats: [dBeatRef('B01')],
            meta: {
              sound_events: ['1 开场基底 城市底噪', '2 N/A'],
              audiovisual_signature: {
                medium: '实拍', aspect: '16:9', color_ids: { S1: '绯红' }, texture: ['霓虹'],
                core_theme: '她将珍珠掷入怒海', master_dna: ['锋利'], genre_formula: { opening: 'o', turn: 't', climax: 'c', ending: 'e' },
              },
            },
            props: [{ id: 'P1', name: 'phone', state_by_beat: { B01: '黑屏→亮屏→黑屏' } }],
          }),
      }),
    )
    expect(r.ok).toBe(true)
    const sb = r.storyboard
    expect(sb.meta.sound_events).toEqual(['1 开场基底 城市底噪', '2 N/A'])
    expect((sb.meta.audiovisual_signature as Record<string, unknown>).medium).toBe('实拍')
    expect(sb.props[0].state_by_beat.B01).toBe('黑屏→亮屏→黑屏')
    // S2 meta 在场时 G-sound/G-signature 应零违规（规范槽名 + 字段齐全 + 一角色一色相）
    expect(r.gates.filter((g) => g.rule === 'G-sound' || g.rule === 'G-signature')).toEqual([])
  })
})

describe('P2-4/P2-5（对抗审查修复）：resume 对账 / 词边界 / 取消穿透', () => {
  it('P2-4b：resume 换剧本 → resume_script_mismatch critical 阻断，S1/S2 不重跑', async () => {
    const pending = await orchestrateDirecting({ script: '原始剧本文本。', awaitUserApproval: true }, baseDeps())
    const r = await orchestrateDirecting(
      { script: '被偷换的新剧本文本。', resumeStoryboard: pending.storyboard },
      baseDeps({
        scriptAnalystRunner: async () => { throw new Error('S1 不应重跑') },
        beatDirectorRunner: async () => { throw new Error('S2 不应重跑') },
      }),
    )
    expect(r.ok).toBe(false)
    expect(r.gates.some((g) => g.rule === 'resume_script_mismatch' && g.severity === 'critical')).toBe(true)
    expect(r.status).toBe('completed')
  })

  it('P2-4c：门点名 B01-S10 不得误伤健康镜 B01-S1（includes 子串陷阱）', async () => {
    const done = await orchestrateDirecting({ script: 'x' }, baseDeps())
    const ir = done.storyboard
    const keptText = ir.beats[0].shots[0].prompt?.text ?? ''
    // 同 Beat 克隆出 B01-S10（camera 置空违规）；镜号连续门也会点名 B01-S10
    const b = ir.beats[0]
    b.shots[0].time = '00:04'
    const s10 = JSON.parse(JSON.stringify(b.shots[0]))
    s10.id = 'B01-S10'
    s10.camera = ''
    b.shots.push(s10)
    let writerCalls = 0
    const r = await orchestrateDirecting(
      { resumeStoryboard: ir },
      baseDeps({
        shotWriterRunner: async () => { writerCalls++; return JSON.stringify({ shots: [{ what: 'wide shot', who: null, duration: 5, camera: 'wide push in', action: '', micro: '', carry: '', ambient: 'city hum' }] }) },
      }),
    )
    // includes 变异会让 'B01-S10' 匹配到 B01-S1 → 健康镜也被重写（writer=2）
    expect(writerCalls).toBe(1)
    expect(r.storyboard.beats[0].shots[0].prompt?.text).toBe(keptText)
  })

  it('P2-5：S3 writer 取消（CallerCancelledError）穿透编排器，不被吞成 advisory', async () => {
    const pending = await orchestrateDirecting({ script: 'x', awaitUserApproval: true }, baseDeps())
    await expect(
      orchestrateDirecting(
        { resumeStoryboard: pending.storyboard },
        baseDeps({ shotWriterRunner: async () => { throw new CallerCancelledError('已被调用方取消') } }),
      ),
    ).rejects.toThrow(/已被调用方取消/)
  })
})

describe('A 路对抗审查回归：P0×2 / P1×5 / P2 投影', () => {
  it('P0-1a：单镜违规一轮修复复审通过 → repairer 恰 1 次，loopExhausted=false', async () => {
    let repairs = 0
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        beatDirectorRunner: async () =>
          JSON.stringify({ beats: [{ ...BEATS[0], shots: [{ ...BEATS[0].shots[0], sound: '' }] }] }),
        repairerRunner: async () => {
          repairs++
          return JSON.stringify({ what: 'wide shot', who: null, sound: 'rain on glass' })
        },
      }),
    )
    expect(repairs).toBe(1)
    expect(r.ok).toBe(true)
    expect(r.loopExhausted).toBe(false)
  })

  it('P0-1b：结构性修不掉 → 每镜烧满 2 轮 → loopExhausted=true、ok=false（旧实现 1 次即止且 ok=true）', async () => {
    let repairs = 0
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        beatDirectorRunner: async () =>
          JSON.stringify({ beats: [{ ...BEATS[0], shots: [{ ...BEATS[0].shots[0], sound: '' }] }] }),
        repairerRunner: async () => {
          repairs++
          return JSON.stringify({ what: 'still broken' })
        },
      }),
    )
    expect(repairs).toBe(2)
    expect(r.ok).toBe(false)
    expect(r.loopExhausted).toBe(true)
    expect(r.advisories.some((a) => a.startsWith('loop_exhausted'))).toBe(true)
  })

  it('P0-2：非首 Beat 缺 continuity_handoff → 记 G-handoff 门而非 TypeError 崩链', async () => {
    const done = await orchestrateDirecting({ script: 'x' }, baseDeps())
    const ir = done.storyboard
    const b2 = JSON.parse(JSON.stringify(ir.beats[0]))
    b2.id = 'B02'
    b2.shots = b2.shots.map((s: { id: string }) => ({ ...s, id: 'B02-S1', continuity_handoff: undefined }))
    ir.beats.push(b2)
    const gates = checkDirectingIr(ir, { strict: false })
    expect(gates.some((g) => g.rule === 'G-handoff' && g.detail.includes('B02-S1'))).toBe(true)
  })

  it('P1-1：resume + await_user_approval 同传 → 忽略挂起（advisory 可观测），不永久死锁', async () => {
    const pending = await orchestrateDirecting({ script: 'x', awaitUserApproval: true }, baseDeps())
    const r = await orchestrateDirecting(
      { script: 'x', awaitUserApproval: true, resumeStoryboard: pending.storyboard },
      baseDeps({
        scriptAnalystRunner: async () => { throw new Error('S1 不应重跑') },
        beatDirectorRunner: async () => { throw new Error('S2 不应重跑') },
        shotWriterRunner: async () => { throw new Error('S3 不应重跑（已批准稿）') },
      }),
    )
    expect(r.status).toBe('completed')
    expect(r.advisories).toContain('await_user_approval_ignored_resume')
  })

  it('P1-2：S2 幻觉 prompt 不得击穿 R13 skip——新鲜装配剥除 prompt/audit', async () => {
    let writerCalls = 0
    const hallucinated = JSON.parse(BEAT_DIRECTOR_OUT)
    ;(hallucinated.beats[0].shots[0] as Record<string, unknown>).prompt = { text: '幻觉稿', token_count: 1 }
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        beatDirectorRunner: async () => JSON.stringify(hallucinated),
        shotWriterRunner: async () => {
          writerCalls++
          return SHOT_WRITER_OUT
        },
      }),
    )
    expect(writerCalls).toBe(1)
    expect(r.storyboard.beats[0].shots[0].prompt?.text).not.toBe('幻觉稿')
  })

  it('P1-3：S3 产出 who 对不上 → 单产出回退直取，不静默丢弃', async () => {
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        shotWriterRunner: async () =>
          JSON.stringify({ shots: [{ what: 'aligned by fallback', who: '完全无关的名字', duration: 5 }] }),
      }),
    )
    expect(r.advisories.some((a) => a.startsWith('shot_writer_unmatched'))).toBe(false)
    expect(r.storyboard.beats[0].shots[0].what).toBe('aligned by fallback')
  })

  it('P1-5：resumeStoryboard 深拷贝——编排不突变调用方对象', async () => {
    const pending = await orchestrateDirecting({ script: 'x', awaitUserApproval: true }, baseDeps())
    const snapshot = JSON.stringify(pending.storyboard)
    await orchestrateDirecting({ resumeStoryboard: pending.storyboard }, baseDeps())
    expect(JSON.stringify(pending.storyboard)).toBe(snapshot)
  })

  it('P2#2：envelope auditor 投影标注来源镜', async () => {
    const r = await orchestrateDirecting({ script: 'x' }, baseDeps())
    expect((r.auditor as { shot_id?: string } | undefined)?.shot_id).toBe('B01-S1')
  })

  // ── 2026-11-26 真实出稿缺陷回归（A/B #44 #46）────────────────────────────
  // 实测事故：h3 返回 ok=true / audit.passed=true，同时 audit.gates 里有 25 条 critical
  // 全都没清。根因是 ok 只看 loopExhausted（烧满 2 轮），而本轮修复调用全部抛错、
  // shotRounds 停在 1，于是永不耗尽 → 谎报通过。以下三条锁死判定语义。
  it('#44a：修复调用抛错 + 终局仍有 critical → ok=false（旧实现谎报 ok=true）', async () => {
    let repairs = 0
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        // 结构性违规：S1 的 purpose_tag 非法且**不是可归一化别名**（orient 已别名→establish，
        // 故用一个未知值），修复器无论怎么修都修不掉
        beatDirectorRunner: async () =>
          JSON.stringify({
            beats: [{ ...BEATS[0], shots: [{ ...BEATS[0].shots[0], purpose_tag: 'totally_bogus' }] }],
          }),
        repairerRunner: async () => {
          repairs++
          throw new Error('SubagentV2Runner 子代理未完成：stopReason=error')
        },
      }),
    )
    expect(repairs).toBe(1) // 第一次抛错即断链，不空转
    expect(r.advisories.some((a) => a.startsWith('repair_failed'))).toBe(true)
    expect(r.storyboard).toBeTruthy() // 产物仍是有效 JSON（不丢稿）
    expect(r.gates.some((g) => g.severity === 'critical')).toBe(true)
    expect(r.ok).toBe(false) // ← 核心：有 critical 未清就是没通过
  })

  it('#44b：无 critical 且烧过预算 → ok=true（不因 corrections>0 误判失败）', async () => {
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        auditorRunner: async () => JSON.stringify({ verdict: 'needs_revision', findings: [{ severity: 'important', dimension: 'd', problem: 'p', requiredFix: 'f' }] }),
      }),
    )
    expect(r.corrections).toBeGreaterThan(0)
    expect(r.gates.some((g) => g.severity === 'critical')).toBe(false)
    expect(r.ok).toBe(true)
  })

  it('#46：S2 吐对象形态 camera → 归一化为字符串，门能看见真实运动语汇', async () => {
    const r = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        beatDirectorRunner: async () =>
          JSON.stringify({
            beats: [{
              ...BEATS[0],
              shots: [{
                ...BEATS[0].shots[0],
                camera: { framing: '中近景', angle: '平视', lens: '长焦', movement: '极缓推近' },
              }],
            }],
          }),
        // S3 成文只补文本字段、不重写 camera——否则测到的是 writer 的值而非归一化结果
        shotWriterRunner: async () =>
          JSON.stringify({
            shots: [{ what: 'wide shot', who: null, duration: 5, action: '', micro: '', carry: '', ambient: 'city hum' }],
          }),
      }),
    )
    const camera = r.storyboard.beats[0].shots[0].camera
    expect(typeof camera).toBe('string')
    expect(camera).toContain('极缓推近') // 真实内容未被 "[object Object]" 吃掉
    expect(r.advisories.some((a) => a.startsWith('s2_field_coerced'))).toBe(true)
    // 门语义不变：归一化后含运动语汇 → 不报 G-cameramotion
    expect(r.gates.some((g) => g.rule === 'G-cameramotion')).toBe(false)
  })

  it('repairs an overlong mixed T2VA shot by changing its purpose tag, not the audit range', async () => {
    let repairs = 0
    const mixedShot = JSON.parse(BEAT_DIRECTOR_OUT) as { beats: Array<{ shots: Array<Record<string, unknown>> }> }
    mixedShot.beats[0]!.shots[0]!.purpose_tag = 'mixed'

    const result = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        beatDirectorRunner: async () => JSON.stringify(mixedShot),
        repairerRunner: async () => {
          repairs++
          return JSON.stringify({ purpose_tag: 'establish' })
        },
      }),
    )

    const shot = result.storyboard.beats[0]!.shots[0]!
    expect(repairs).toBe(1)
    expect(shot.purpose_tag).toBe('establish')
    expect(shot.duration_seconds).toBe(4)
    expect(result.gates.some((gate) => gate.rule === 'G-schema' && gate.detail.includes('duration'))).toBe(false)
    expect(result.ok).toBe(true)
  })

  it('keeps the duration gate critical when the corrected purpose tag still has an incompatible range', async () => {
    let repairs = 0
    const mixedShot = JSON.parse(BEAT_DIRECTOR_OUT) as { beats: Array<{ shots: Array<Record<string, unknown>> }> }
    mixedShot.beats[0]!.shots[0]!.purpose_tag = 'mixed'

    const result = await orchestrateDirecting(
      { script: 'x' },
      baseDeps({
        beatDirectorRunner: async () => JSON.stringify(mixedShot),
        repairerRunner: async () => {
          repairs++
          return JSON.stringify({ purpose_tag: 'action' })
        },
      }),
    )

    const shot = result.storyboard.beats[0]!.shots[0]!
    expect(repairs).toBe(2)
    expect(shot.purpose_tag).toBe('action')
    expect(shot.duration_seconds).toBe(4)
    expect(result.gates.some((gate) => gate.rule === 'G-schema' && gate.severity === 'critical' && gate.detail.includes('duration'))).toBe(true)
    expect(result.ok).toBe(false)
  })
})

/** R3 fixture：单 Beat × 单 ref2va 镜（identity_subject 绑定 S1） */
function dBeatRef(id: string) {
  return {
    id,
    purpose: 'identity lock',
    creative_intent: { state_before: 'a', trigger: 'b', state_after: 'c', audience_takeaway: 'd' },
    location_id: 'L1',
    character_ids: ['S1'],
    shots: [{
      id: `${id}-S1`, purpose_tag: 'dialogue' as const, duration_seconds: 4, stage: 'ref2va' as const,
      what: '御姐 turns toward camera.', who: '御姐', shot_size: '中近景', camera: '平视·静止',
      tags: [], sound: 'voice', route_reason: 'identity lock',
      shot_intent: { new_information: 'turn lands', narrative_subject: 'turn', contains_reaction: true },
      reference_plan: [{ role: 'identity_subject', target: 'S1', h3_label: 'Subject 1' }],
      direction: { performance: 'p', staging: 's', cinematography: 'c', dialogue: null, micro_performance: 'm' },
      continuity_handoff: { positions: 'center', emotion: 'calm', props: 'none', audio: 'voice' },
    }],
  }
}
