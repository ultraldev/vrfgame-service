import { build } from '@test/helper'
import { describe, expect, it, vi } from 'vitest'

function session() {
  return {
    session: {
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      id: 'session-1',
      token: 'token-1',
      updatedAt: new Date(),
      userId: 'player-user',
    },
    user: {
      banExpires: null,
      banned: false,
      createdAt: new Date(),
      email: 'player@test.local',
      emailVerified: true,
      id: 'player-user',
      image: null,
      name: 'Player',
      role: 'user',
      updatedAt: new Date(),
    },
  }
}

describe('user preferences', () => {
  it('requires authentication', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const responses = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/users/preferences' }),
      app.inject({
        body: { currency: 'USDT' },
        method: 'PATCH',
        url: '/api/v1/users/preferences',
      }),
    ])

    expect(responses.map((response) => response.statusCode)).toStrictEqual([
      401, 401,
    ])
  })

  it('returns the current preference', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)
    vi.spyOn(app.db.query.user, 'findFirst').mockResolvedValue({
      currency: 'USDT',
    } as never)

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users/preferences',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toStrictEqual({ currency: 'USDT' })
  })

  it('validates preference input', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)

    const response = await app.inject({
      body: {},
      method: 'PATCH',
      url: '/api/v1/users/preferences',
    })

    expect(response.statusCode).toBe(400)
  })

  it('rejects disabled currencies', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)
    vi.spyOn(app.db.query.currency, 'findFirst').mockResolvedValue(undefined)

    const response = await app.inject({
      body: { currency: 'brl' },
      method: 'PATCH',
      url: '/api/v1/users/preferences',
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({
      message: 'Selected currency is unavailable',
    })
  })

  it('updates and returns the normalized preference', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)
    vi.spyOn(app.db.query.currency, 'findFirst').mockResolvedValue({
      code: 'USDT',
    } as never)
    const returning = vi
      .fn<() => Promise<{ currency: string | null }[]>>()
      .mockResolvedValue([{ currency: 'USDT' }])
    const where = vi
      .fn<(value: unknown) => { returning: typeof returning }>()
      .mockReturnValue({ returning })
    const set = vi
      .fn<
        (value: Record<string, unknown>) => {
          where: typeof where
        }
      >()
      .mockReturnValue({ where })
    vi.spyOn(app.db, 'update').mockReturnValue({ set } as never)

    const response = await app.inject({
      body: { currency: ' usdt ' },
      method: 'PATCH',
      url: '/api/v1/users/preferences',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toStrictEqual({ currency: 'USDT' })
    expect(set).toHaveBeenCalledWith({
      currency: 'USDT',
      updatedAt: expect.any(Date),
    })
  })
})
