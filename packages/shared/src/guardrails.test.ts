import { describe, expect, it } from 'vitest'
import { detectCustodialSecrets, validateAsset, isValidPublicAddress, scheduleToCsv, toScheduleRows } from './index.ts'

describe('schedule CSV export', () => {
  it('neutralises formula injection, including leading whitespace and fullwidth forms', () => {
    for (const evil of ['=HYPERLINK("x")', ' =1+1', '\n=cmd', '＝1+1', '%x', '+1', '@SUM(A1)']) {
      const csv = scheduleToCsv(toScheduleRows([{ id: '1', category: 'online_account', title: evil, fields: { provider: 'x' }, createdAt: '', updatedAt: '' }]))
      const assetCell = csv.slice(csv.indexOf('\r\n') + 2).split('","')[1]
      expect(assetCell).toBe(`'${evil.replace(/"/g, '""')}`)
    }
  })
})

const kinds = (text: string) => detectCustodialSecrets(text).map((f) => f.kind)

describe('anti-custody guardrail (Invariant 3)', () => {
  it('blocks a 12-word BIP39 seed phrase, including numbered lists', () => {
    expect(kinds('abandon ability able about above absent absorb abstract absurd abuse access accident')).toContain(
      'seed_phrase',
    )
    expect(
      kinds('1. abandon 2. ability 3. able 4. about 5. above 6. absent 7. absorb 8. abstract 9. absurd 10. abuse 11. access 12. accident'),
    ).toContain('seed_phrase')
  })

  it('does not flag ordinary English sentences', () => {
    expect(kinds('Ledger Nano X is kept in the fireproof safe in the study, ask my sister for the key')).toEqual([])
    expect(kinds('Contact the bank branch manager and provide the death certificate and grant of probate')).toEqual([])
  })

  it('blocks raw private keys in hex, WIF, extended and PEM form', () => {
    expect(kinds('key 0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318')).toContain('private_key')
    expect(kinds('5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ')).toContain('private_key')
    expect(
      kinds(
        'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi',
      ),
    ).toContain('private_key')
    expect(kinds('-----BEGIN EC PRIVATE KEY-----\nMHcCAQEE...')).toContain('private_key')
  })

  it('allows public wallet addresses', () => {
    expect(kinds('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toEqual([])
    expect(kinds('0x742d35Cc6634C0532925a3b844Bc454e4438f44e')).toEqual([])
    expect(kinds('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toEqual([])
  })

  it('blocks passwords, PINs and 2FA/backup codes', () => {
    expect(kinds('password: hunter2')).toContain('password')
    expect(kinds('My passcode is 8812abc')).toContain('password')
    expect(kinds('PIN 4821')).toContain('pin')
    expect(kinds('ledger pin is 123456')).toContain('pin')
    expect(kinds('2FA backup codes: 1234-5678 9876-5432 1111-2222')).toContain('two_factor')
    expect(kinds('authenticator secret JBSWY3DPEHPK3PXP')).toContain('two_factor')
  })

  it('validateAsset checks every text field and the public address format', () => {
    const bad = validateAsset({
      category: 'crypto',
      title: 'Cold wallet',
      fields: { network: 'bitcoin', publicAddress: 'not-an-address', notes: 'seed: abandon ability able about above absent absorb abstract absurd abuse access accident' },
    })
    expect(bad.ok).toBe(false)
    expect(bad.errors.map((e) => e.field)).toEqual(expect.arrayContaining(['publicAddress', 'notes']))

    const good = validateAsset({
      category: 'crypto',
      title: 'Cold wallet',
      fields: { network: 'bitcoin', publicAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', custodyType: 'self_custody_hardware' },
    })
    expect(good).toEqual({ ok: true, errors: [] })
  })

  it('validates public addresses per network', () => {
    expect(isValidPublicAddress('ethereum', '0x742d35Cc6634C0532925a3b844Bc454e4438f44e')).toBe(true)
    expect(isValidPublicAddress('ethereum', '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318')).toBe(false)
    expect(isValidPublicAddress('bitcoin', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toBe(true)
    expect(isValidPublicAddress('solana', '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV')).toBe(true)
  })
})
