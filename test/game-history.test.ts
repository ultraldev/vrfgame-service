import { describe, expect, it, vi } from 'vitest'

describe('game history routes', () => {
  it('guards personal game history', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/games/history',
    })

    expect(response.statusCode).toBe(401)
  })

  it('guards personal game statistics', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/games/statistics',
    })

    expect(response.statusCode).toBe(401)
  })
})
