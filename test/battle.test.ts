import { describe, expect, it, vi } from 'vitest'

describe('battle routes', () => {
  it('returns the default battle settings without a stored row', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.db.query.caseBattleSettings, 'findFirst').mockResolvedValue(
      undefined,
    )

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/battles/settings',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      allowedModes: ['standard', 'crazy'],
      maxRounds: 10,
      maxSlots: 6,
      rakeBps: 0,
    })
  })

  it('serves an empty signed-out battle lobby', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)
    vi.spyOn(app.db.query.caseBattle, 'findMany').mockResolvedValue([])

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/battles',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toStrictEqual({ items: [], nextCursor: null })
  })

  it('requires authentication to create a battle', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject({
      body: {
        crateSlugs: ['starter'],
        mode: 'standard',
        slotCount: 2,
      },
      headers: { 'idempotency-key': 'battle-create-test' },
      method: 'POST',
      url: '/api/v1/battles',
    })

    expect(response.statusCode).toBe(401)
  })

  it('requires authentication to change a battle', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject({
      body: { status: 'locked' },
      method: 'PATCH',
      url: `/api/v1/battles/${crypto.randomUUID()}`,
    })

    expect(response.statusCode).toBe(401)
  })
})
