import { describe, expect, it, vi } from 'vitest'

import {
  annotateWageringBonusTiers,
  nextWageringBonusTier,
} from '@/modules/bonus/util'

describe('wagering bonus helpers', () => {
  it('annotates claimed and claimable tiers', () => {
    const tiers = annotateWageringBonusTiers(500_000_000n, new Set([1]))
    expect(tiers[0]).toMatchObject({ claimable: false, claimed: true })
    expect(tiers[1]).toMatchObject({ claimable: true, claimed: false })
    expect(tiers[2]).toMatchObject({ claimable: false, claimed: false })
  })

  it('returns the lowest unmet tier', () => {
    expect(nextWageringBonusTier(500_000_000n, new Set([1]))).toMatchObject({
      tier: 3,
    })
  })
})

describe('bonus routes', () => {
  it('serves a signed-out ladder', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)
    vi.spyOn(app.db.query.currency, 'findFirst').mockResolvedValue({
      archivedAt: null,
      bettingEnabled: true,
      code: 'USDT',
      decimals: 6,
      enabled: true,
      locale: 'en-US',
      symbol: '₮',
      type: 'crypto',
      walletEnabled: true,
    })
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/promotions',
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().items).toContainEqual(
      expect.objectContaining({
        cashbackBps: 200,
        code: 'wagering-bonus',
        currency: 'USDT',
        wagered: '0.00',
      }),
    )
  })

  it('guards wagering bonus claims', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)
    const response = await app.inject({
      body: { currency: 'USDT', tier: 1 },
      method: 'POST',
      url: '/api/v1/promotions/wagering-bonus/claims',
    })
    expect(response.statusCode).toBe(401)
  })
})
