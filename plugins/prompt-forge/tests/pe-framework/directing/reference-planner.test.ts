import { describe, expect, it } from 'vitest'
import { planSuppliedH3References } from '../../../src/packs/h3/agents/reference-planner/index.js'
import { buildGoodIr } from './ir-schema.test.js'

describe('H3 supplied-reference planning (D3)', () => {
  it('binds exact picture/video/audio records and retains caller locators', () => {
    const ir = buildGoodIr()
    const shot = ir.beats[0].shots[0]
    shot.stage = 'ref2va'
    shot.reference_plan = [
      { role: 'identity_subject', target: 'S1', h3_label: 'Subject 1' },
      { role: 'motion_video', target: 'street-clip', h3_label: 'Video 1' },
      { role: 'audio_reference', target: 'city-bed', h3_label: 'Audio 1' },
    ]
    ir.beats = [{ ...ir.beats[0], shots: [shot] }]
    const plan = planSuppliedH3References(ir, [
      { who: '御姐', image: 'refs/real-person.png', width: 640, height: 480 },
      { kind: 'video', label: 'street-clip', path: 'refs/real-street.mp4', duration_seconds: 4 },
      { kind: 'audio', label: 'city-bed', path: 'refs/real-city.wav', duration_seconds: 12 },
    ])
    expect(plan.gaps).toEqual([])
    expect(plan.bindings.map(({ role, path }) => [role, path])).toEqual([
      ['identity_subject', 'refs/real-person.png'],
      ['motion_video', 'refs/real-street.mp4'],
      ['audio_reference', 'refs/real-city.wav'],
    ])
    expect(plan.pictures[0].image).toBe('refs/real-person.png')
    expect(plan.videos[0].path).toBe('refs/real-street.mp4')
    expect(plan.audios[0].path).toBe('refs/real-city.wav')
  })

  it('keeps unavailable and ambiguous mappings visible without placeholder paths', () => {
    const ir = buildGoodIr()
    const shot = ir.beats[0].shots[0]
    shot.stage = 'ref2va'
    shot.reference_plan = [
      { role: 'motion_video', target: 'missing-clip', h3_label: 'Video 1' },
      { role: 'audio_reference', target: 'city-bed', h3_label: 'Audio 1' },
    ]
    ir.beats = [{ ...ir.beats[0], shots: [shot] }]
    const plan = planSuppliedH3References(ir, [
      { kind: 'video', label: 'clip-a', path: 'assets/a.mp4', duration_seconds: 2 },
      { kind: 'video', label: 'clip-b', path: 'assets/b.mp4', duration_seconds: 3 },
    ])
    expect(plan.bindings).toEqual([])
    expect(plan.gaps).toContain('B01-S1:motion_video:missing-clip:missing_reference')
    expect(plan.gaps).toContain('B01-S1:audio_reference:city-bed:missing_reference')
    expect(JSON.stringify(plan)).not.toContain('placeholder')
  })
})
