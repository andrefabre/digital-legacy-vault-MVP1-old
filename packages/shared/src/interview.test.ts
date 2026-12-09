import { describe, expect, it } from 'vitest'
import { INTERVIEW, draftsFromInterview, type InterviewAnswers } from './interview.ts'
import { validateAsset } from './guardrails.ts'

describe('guided setup interview', () => {
  it('asks one yes/no question per category, each with quick picks', () => {
    expect(INTERVIEW.map((s) => s.category)).toEqual(['financial', 'crypto', 'digital_ip', 'online_account', 'physical_location'])
    for (const s of INTERVIEW) {
      expect(s.question).toMatch(/\?$/)
      expect(s.picks.length).toBeGreaterThan(1)
    }
  })

  it('turns answers into valid structured assets, one per comma-separated name', () => {
    const answers: InterviewAnswers = {
      financial: { bank: 'Commonwealth Bank, ING', super: 'AustralianSuper' },
      crypto: { exchange: 'CoinSpot', hardware: 'Fireproof safe, home study' },
      online_account: { email: 'Gmail' },
      physical_location: { will: 'With Harbour & Co, Perth' },
    }
    const drafts = draftsFromInterview(answers)
    expect(drafts.map((d) => d.draft.title)).toEqual([
      'Commonwealth Bank bank account',
      'ING bank account',
      'AustralianSuper superannuation',
      'CoinSpot exchange account',
      'Hardware wallet',
      'Gmail email account',
      'Original Will',
    ])
    for (const d of drafts) {
      expect(d.errors).toEqual([])
      expect(validateAsset(d.draft).ok).toBe(true)
    }
    const hw = drafts.find((d) => d.draft.title === 'Hardware wallet')!
    expect(hw.draft.fields).toMatchObject({ custodyType: 'self_custody_hardware', hardwareLocation: 'Fireproof safe, home study' })
  })

  it('ignores blank picks and categories answered "no"', () => {
    expect(draftsFromInterview({ financial: { bank: '  ' }, crypto: {} })).toEqual([])
  })

  it('runs every answer through the anti-custody guardrail', () => {
    const drafts = draftsFromInterview({
      online_account: { email: 'Gmail password: hunter22' },
      physical_location: { safe: 'Study, combination 4821' },
    })
    expect(drafts.every((d) => d.errors.length > 0)).toBe(true)
    expect(drafts[0]!.errors[0]!.kind).toBe('password')
  })
})
