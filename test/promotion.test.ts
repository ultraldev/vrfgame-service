import { describe, expect, it, vi } from 'vitest'

import {
  addPromotionWindow,
  computeBpsAmount,
  findDepositBonusPreset,
  isWithinPromotionWindow,
  newUserActivityStatus,
  NEW_USER_DEPOSIT_WINDOW_MS,
} from '@/modules/promotion/util'

describe('promotion helpers', () => {
  it('matches only configured deposit presets', () => {
    expect(findDepositBonusPreset(1000n, 2)?.bonusBps).toBe(500)
    expect(findDepositBonusPreset(2000n, 2)?.bonusBps).toBe(800)
    expect(findDepositBonusPreset(50_000_000n, 6)?.bonusBps).toBe(1000)
    expect(findDepositBonusPreset(2500n, 2)).toBeUndefined()
  })

  it('uses a half-open new-user window', () => {
    const registeredAt = new Date('2026-11-18T00:00:00.000Z')
    const end = addPromotionWindow(registeredAt, NEW_USER_DEPOSIT_WINDOW_MS)

    expect(
      isWithinPromotionWindow(
        registeredAt,
        registeredAt,
        NEW_USER_DEPOSIT_WINDOW_MS,
      ),
    ).toBeTruthy()
    expect(
      isWithinPromotionWindow(
        registeredAt,
        new Date(end.getTime() - 1),
        NEW_USER_DEPOSIT_WINDOW_MS,
      ),
    ).toBeTruthy()
    expect(
      isWithinPromotionWindow(registeredAt, end, NEW_USER_DEPOSIT_WINDOW_MS),
    ).toBeFalsy()
  })

  it('floors percentage rewards to minor units', () => {
    expect(computeBpsAmount(1000n, 500)).toBe(50n)
    expect(computeBpsAmount(101n, 200)).toBe(2n)
  })

  it('maps new-user activity windows to promotion statuses', () => {
    const endsAt = new Date('2026-11-18T03:00:00.000Z')

    expect(
      newUserActivityStatus(true, new Date('2026-11-18T02:59:59.999Z'), endsAt),
    ).toBe('active')
    expect(newUserActivityStatus(true, endsAt, endsAt)).toBe('expired')
    expect(newUserActivityStatus(false, new Date(), endsAt)).toBe('unavailable')
  })
})

describe('promotion routes', () => {
  it('returns signed-out promotion state without authentication', async () => {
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
        code: 'new-user-deposit-bonus',
        status: 'signed_out',
      }),
    )
    expect(response.json().items).toContainEqual(
      expect.objectContaining({
        bonusBps: 200,
        code: 'new-user-cashback',
        status: 'signed_out',
      }),
    )
    expect(response.json().items).toContainEqual(
      expect.objectContaining({
        bonusAmount: '3',
        code: 'new-user-leaderboard-bonus',
        currency: 'USDT',
        status: 'signed_out',
      }),
    )
  })

  it('guards the deposit bonus claim endpoint', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)
    const response = await app.inject({
      body: {},
      method: 'POST',
      url: '/api/v1/promotions/new-user-deposit-bonus/claims',
    })

    expect(response.statusCode).toBe(401)
  })
})
