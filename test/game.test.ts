import { build } from '@test/helper'
import { describe, expect, it, vi } from 'vitest'

import {
  FAIRNESS_ALGORITHM_VERSION,
  legacyRangedInt,
  legacyRoll,
  pfRangedInt,
  roll,
} from '@/modules/game/fairness'
import { GameListQuery } from '@/modules/game/schema'
import {
  decodeGameCursor,
  encodeGameCursor,
  gameCoverUrl,
} from '@/modules/game/util'

describe('game catalog helpers', () => {
  it('parses list filters and defaults', () => {
    expect(GameListQuery.parse({})).toStrictEqual({
      limit: 24,
      sort: 'default',
    })
    expect(
      GameListQuery.parse({
        cursor: 'cursor',
        isFeatured: 'false',
        isHot: 'true',
        isNew: 'false',
        limit: '50',
        search: 'dice',
        sort: 'newest',
      }),
    ).toStrictEqual({
      cursor: 'cursor',
      isFeatured: false,
      isHot: true,
      isNew: false,
      limit: 50,
      search: 'dice',
      sort: 'newest',
    })
  })

  it('round-trips a sort-specific cursor', () => {
    const cursor = encodeGameCursor(
      {
        createdAt: new Date('2026-11-13T00:00:00.000Z'),
        slug: 'dice',
        sortOrder: 2,
      },
      'newest',
    )

    expect(decodeGameCursor(cursor, 'newest')).toStrictEqual({
      createdAt: new Date('2026-11-13T00:00:00.000Z'),
      slug: 'dice',
      sort: 'newest',
      sortOrder: 2,
    })
    expect(() => decodeGameCursor(cursor, 'default')).toThrow('Invalid cursor')
  })

  it('rejects malformed cursors', () => {
    expect(() => decodeGameCursor('not%a%cursor', 'default')).toThrow(
      'Invalid cursor',
    )
  })

  it('picks game cover assets in display order', () => {
    expect(
      gameCoverUrl([
        { locale: 'en', type: 'banner', url: 'banner' },
        { locale: 'en', type: 'thumbnail', url: 'thumbnail' },
        { locale: 'en', type: 'icon', url: 'icon' },
      ]),
    ).toBe('thumbnail')
    expect(
      gameCoverUrl([
        { locale: 'pt-BR', sortOrder: 1, type: 'thumbnail', url: 'pt' },
        { locale: 'en', sortOrder: 0, type: 'thumbnail', url: 'en' },
      ]),
    ).toBe('en')
  })
})

describe('game routes', () => {
  it('validates list filters before resolving the catalog', async () => {
    const app = await build()

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/games?limit=101',
    })

    expect(response.statusCode).toBe(400)
  })

  it('guards player-specific game endpoints', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const responses = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/games/favorites' }),
      app.inject({ method: 'GET', url: '/api/v1/games/recent' }),
      app.inject({ method: 'PUT', url: '/api/v1/games/favorites/dice' }),
      app.inject({ method: 'DELETE', url: '/api/v1/games/favorites/dice' }),
      app.inject({ method: 'POST', url: '/api/v1/games/dice/plays' }),
    ])

    expect(responses.map((response) => response.statusCode)).toStrictEqual([
      401, 401, 401, 401, 401,
    ])
  })

  it('validates game slugs before resolving a game', async () => {
    const app = await build()

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/games/Not%20A%20Slug',
    })

    expect(response.statusCode).toBe(400)
  })
})

describe('provably fair ranged integers', () => {
  it('stays in range and is deterministic', () => {
    for (const bound of [1, 2, 3, 13, 20, 25]) {
      const value = pfRangedInt('server', 'client', 7, 0, bound)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(bound)
      expect(pfRangedInt('server', 'client', 7, 0, bound)).toBe(value)
    }
  })

  it('rejects a non-positive bound', () => {
    expect(() => pfRangedInt('server', 'client', 1, 0, 0)).toThrow(
      'Random bound must be a positive integer',
    )
  })

  it('samples every bucket of a non-power-of-two bound', () => {
    const seen = new Set<number>()
    for (let nonce = 0; nonce < 200; nonce += 1) {
      const value = pfRangedInt('server', 'client', nonce, 0, 13)
      expect(value).toBeLessThan(13)
      seen.add(value)
    }
    expect(seen.size).toBe(13)
  })
})

describe('fairness algorithm versioning', () => {
  it('keeps the legacy mapping reproducible for old settlements', () => {
    const legacy = legacyRangedInt('server', 'client', 3, 0, 25)
    expect(pfRangedInt('server', 'client', 3, 0, 25, 1)).toBe(legacy)
    expect(legacyRoll('server', 'client', 3)).toBe(
      roll('server', 'client', 3, 1),
    )
  })

  it('uses the unbiased mapping for current settlements', () => {
    expect(pfRangedInt('server', 'client', 3, 0, 25)).toBe(
      pfRangedInt('server', 'client', 3, 0, 25, FAIRNESS_ALGORITHM_VERSION),
    )
    expect(
      roll('server', 'client', 3, FAIRNESS_ALGORITHM_VERSION),
    ).toBeGreaterThanOrEqual(0)
  })
})
