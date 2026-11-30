import { describe, expect, it } from 'vitest'
import { h3Team } from '../../../src/packs/h3/pack.js'

describe('H3 role output schemas (D2)', () => {
  it('every baseline role declares a serializable object schema with a role contract', () => {
    for (const [roleId, role] of Object.entries(h3Team.roles)) {
      expect(role.outputSchema.name, roleId).not.toBe('')
      expect(role.outputSchema.json.type, roleId).toBe('object')
      expect(role.outputSchema.json.properties, roleId).toBeTruthy()
      expect(role.outputSchema.json.required, roleId).toEqual(expect.any(Array))
      expect(() => JSON.parse(JSON.stringify(role.outputSchema.json)), roleId).not.toThrow()
    }
  })

  it('matches the persona output contracts for all five H3 roles', () => {
    const properties = (roleId: keyof typeof h3Team.roles) =>
      (h3Team.roles[roleId].outputSchema.json.properties ?? {}) as Record<string, any>
    const required = (roleId: keyof typeof h3Team.roles) =>
      h3Team.roles[roleId].outputSchema.json.required as string[]

    expect(required('script-analyst')).toEqual(expect.arrayContaining(['characters', 'locations', 'props', 'info_cuts']))
    expect(required('beat-director')).toEqual(expect.arrayContaining(['beats', 'meta', 'props']))
    expect(required('writer')).toContain('shots')
    expect(required('continuity-auditor')).toEqual(expect.arrayContaining(['verdict', 'findings']))
    expect(properties('continuity-auditor').verdict).toEqual({ enum: ['pass', 'needs_revision'] })
    expect(required('repairer')).toEqual(expect.arrayContaining(['what', 'who', 'duration_seconds', 'camera', 'dialogue']))
    expect(properties('repairer').purpose_tag).toEqual({ enum: ['dialogue', 'mixed', 'action', 'establish', 'insert', 'reaction'] })
    expect(required('repairer')).not.toContain('purpose_tag')

    const beatProperties = properties('beat-director').beats as Record<string, any>
    const shotProperties = beatProperties.items.properties.shots.items.properties
    expect(shotProperties.reference_plan.items.properties.role.enum).toContain('composition_picture')
    expect(shotProperties.reference_plan.items.properties.role.enum).toContain('motion_video')
    expect(shotProperties.reference_plan.items.properties.role.enum).toContain('audio_reference')
  })
})
