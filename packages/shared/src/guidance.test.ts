import { describe, expect, it } from 'vitest'
import { executorChecklist, guidanceFor, scheduleToCsv, toScheduleRows, type Asset } from './index.ts'

const asset = (category: Asset['category'], fields: Record<string, string>, title = 'Asset'): Asset => ({
  id: `id-${title}`,
  category,
  title,
  fields,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
})

describe('executor guidance', () => {
  it('puts the owner\'s own claim instructions first', () => {
    const steps = guidanceFor(asset('financial', { institution: 'CommBank', accountType: 'bank', claimInstructions: 'Ring Jo at the branch' }))
    expect(steps[0]!.text).toBe("Owner's instructions: Ring Jo at the branch")
    expect(steps.some((s) => s.text.includes('CommBank'))).toBe(true)
  })

  it('tailors super, exchange and self-custody advice, and always warns about seed phrases for crypto', () => {
    expect(guidanceFor(asset('financial', { accountType: 'superannuation' })).map((s) => s.text).join(' ')).toMatch(/binding death benefit nomination/)
    const exchange = guidanceFor(asset('crypto', { custodyType: 'exchange', exchangeOrWallet: 'CoinSpot', publicAddress: 'bc1qxyz' }))
    expect(exchange.map((s) => s.text).join(' ')).toMatch(/CoinSpot.*AUSTRAC/)
    const hardware = guidanceFor(asset('crypto', { custodyType: 'self_custody_hardware', hardwareLocation: 'Home safe' }))
    expect(hardware[0]!.text).toContain('Home safe')
    for (const steps of [exchange, hardware]) expect(steps.some((s) => s.warning && /seed phrase/.test(s.text))).toBe(true)
  })

  it('recognises well-known online providers and the owner\'s wishes', () => {
    const steps = guidanceFor(asset('online_account', { provider: 'Apple iCloud', desiredAction: 'download_then_close' }))
    expect(steps[0]!.text).toMatch(/Legacy Contact/)
    expect(steps.map((s) => s.text)).toContain('The owner asked for their data to be downloaded first, then the account closed.')
  })

  it('builds a checklist with unique ids and adds a next-step column to the CSV', () => {
    const payload = {
      schema: 1 as const,
      owner: { displayName: 'Ada' },
      assets: [asset('digital_ip', { assetType: 'domain', identifier: 'example.com.au', registrarOrPlatform: 'VentraIP' }, 'Domain'), asset('physical_location', { itemDescription: 'Will', location: 'Safe' }, 'Will')],
    }
    const list = executorChecklist(payload)
    expect(list.map((s) => s.title)).toEqual(['First steps', 'Domain', 'Will'])
    const ids = list.flatMap((s) => s.items.map((i) => i.id))
    expect(new Set(ids).size).toBe(ids.length)
    const rows = toScheduleRows(payload.assets)
    expect(rows[0]!.nextStep).toMatch(/example\.com\.au/)
    expect(scheduleToCsv(rows).split('\r\n')[0]).toContain('"Suggested next step"')
  })
})
