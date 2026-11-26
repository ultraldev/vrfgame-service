import { build } from '@test/helper'
import { describe, expect, it, vi } from 'vitest'

const ADMIN_EMAIL = 'admin@test.local'

function adminSession() {
  return {
    session: {
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      id: 'session-1',
      token: 'token-1',
      updatedAt: new Date(),
      userId: 'admin-user',
    },
    user: {
      banExpires: null,
      banned: false,
      createdAt: new Date(),
      email: ADMIN_EMAIL,
      emailVerified: true,
      id: 'admin-user',
      image: null,
      name: 'Admin',
      role: 'admin',
      updatedAt: new Date(),
    },
  }
}

function playerSession() {
  const session = adminSession()
  return {
    session: { ...session.session, userId: 'player-user' },
    user: { ...session.user, id: 'player-user', role: 'user' },
  }
}

describe('admin routes', () => {
  it('rejects anonymous callers', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const responses = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/admin/users' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/fiat/payouts' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/risk/events' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/risk/exposure' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/audit/events' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/cases' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/games' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/acquisition/channels' }),
      app.inject({
        method: 'GET',
        url: '/api/v1/admin/acquisition/reports/cohorts?timezone=GMT%2B0&from=2026-11-01&to=2026-11-07',
      }),
      app.inject({ method: 'GET', url: '/api/v1/admin/dashboard/analytics' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/payment/providers' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/battles' }),
      app.inject({ method: 'GET', url: '/api/v1/admin/raffles' }),
      app.inject({
        body: {
          amount: '1',
          direction: 'credit',
          reason: 'manual correction',
        },
        headers: { 'idempotency-key': 'anonymous-retry-key' },
        method: 'POST',
        url: '/api/v1/admin/users/player-user/wallets/USDT/transactions',
      }),
      app.inject({
        method: 'GET',
        url: '/api/v1/admin/users/player-user/wallets/USDT/transactions',
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/admin/battles/00000000-0000-4000-8000-000000000000/cancellations',
      }),
    ])

    expect(responses.map((response) => response.statusCode)).toStrictEqual([
      401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 401,
      401,
    ])
  })

  it('rejects authenticated players', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      playerSession() as never,
    )

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/fiat/payouts',
    })

    expect(response.statusCode).toBe(403)
  })

  it('validates admin input bodies', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      adminSession() as never,
    )

    const response = await app.inject({
      body: {
        amount: '1',
        direction: 'sideways',
        reason: 'manual correction',
      },
      method: 'POST',
      url: '/api/v1/admin/users/player-user/wallets/USDT/transactions',
    })

    expect(response.statusCode).toBe(400)
  })

  it('requires idempotency keys for wallet transactions', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      adminSession() as never,
    )

    const response = await app.inject({
      body: {
        amount: '1',
        costType: 'none',
        direction: 'credit',
      },
      method: 'POST',
      url: '/api/v1/admin/users/player-user/wallets/USDT/transactions',
    })

    expect(response.statusCode).toBe(400)
  })

  it('validates admin resource inputs', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      adminSession() as never,
    )

    const responses = await Promise.all([
      app.inject({
        body: { name: '' },
        method: 'POST',
        url: '/api/v1/admin/acquisition/channels',
      }),
      app.inject({
        body: {
          accountType: 'demo',
          email: 'not-an-email',
          name: 'Demo',
          note: 'Test account',
          owner: 'ops',
          password: 'password-1',
        },
        method: 'POST',
        url: '/api/v1/admin/users',
      }),
      app.inject({
        body: {},
        method: 'PATCH',
        url: '/api/v1/admin/users/player-user',
      }),
      app.inject({
        method: 'GET',
        url: '/api/v1/admin/acquisition/reports/cohorts?timezone=GMT%2B0&from=2026-10-01&to=2026-11-01',
      }),
      app.inject({
        body: { items: [], prices: [] },
        method: 'POST',
        url: '/api/v1/admin/cases',
      }),
      app.inject({
        body: { sourceCaseId: 'not-a-case-id' },
        method: 'POST',
        url: '/api/v1/admin/cases',
      }),
      app.inject({
        body: { maxSlots: 99 },
        method: 'PATCH',
        url: '/api/v1/admin/battles/settings',
      }),
      app.inject({
        body: { maxBet: 'not-an-amount', minBet: '1' },
        method: 'PUT',
        url: '/api/v1/admin/games/game-1/limits/USDT',
      }),
      app.inject({
        body: { type: 'self_exclusion' },
        method: 'POST',
        url: '/api/v1/admin/risk/exclusions',
      }),
      app.inject({
        body: { enabled: 'yes' },
        method: 'PATCH',
        url: '/api/v1/admin/payment/providers/kucoinpay',
      }),
      app.inject({
        body: { type: 'icon', url: 'https://example.com/icon.webp' },
        method: 'POST',
        url: '/api/v1/admin/games/game-1/assets',
      }),
      app.inject({
        body: {
          type: 'icon',
          uploadId: '00000000-0000-4000-8000-000000000001',
          url: 'https://example.com/icon.webp',
        },
        method: 'POST',
        url: '/api/v1/admin/games/game-1/assets',
      }),
      app.inject({
        body: {
          category: 'cs2',
          durationSec: 60,
          earlyWindowSec: 1,
          giftCapBps: 0,
          imageUrl: 'https://example.com/raffle.webp',
          name: 'Test raffle',
          payoutAmount: '1',
          payoutCurrency: 'USDT',
          slug: 'test-raffle',
          tauBps: 1000,
          tauEarlyBps: 0,
        },
        method: 'POST',
        url: '/api/v1/admin/raffles',
      }),
    ])

    expect(responses.map((response) => response.statusCode)).toStrictEqual([
      400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400,
    ])
  })
})
