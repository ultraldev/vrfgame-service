import { describe, expect, it, vi } from 'vitest'

import {
  isWindowImmature,
  listLocalDays,
  localDayEndUtc,
  localDayStartUtc,
  ratePercent,
} from '@/modules/acquisition/util'

describe('acquisition cohort utilities', () => {
  it('converts local reporting days to UTC windows', () => {
    expect(localDayStartUtc('2026-11-01', 8).toISOString()).toBe(
      '2026-10-31T16:00:00.000Z',
    )
    expect(localDayEndUtc('2026-11-01', 8).toISOString()).toBe(
      '2026-11-01T16:00:00.000Z',
    )
  })

  it('marks retention windows as immature until they close', () => {
    const day = '2026-11-01'
    const d3End = new Date('2026-11-04T16:00:00.000Z')

    expect(isWindowImmature(day, 8, 72, d3End)).toBeFalsy()
    expect(
      isWindowImmature(day, 8, 72, new Date(d3End.getTime() - 1)),
    ).toBeTruthy()
  })

  it('lists inclusive local report days', () => {
    expect(listLocalDays('2026-11-01', '2026-11-03')).toStrictEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
    ])
  })

  it('formats rates without hiding zero denominators', () => {
    expect(ratePercent(1, 4)).toBe(25)
    expect(ratePercent(0, 0)).toBe(0)
  })
})

describe('acquisition routes', () => {
  it('sets the first-touch acquisition cookie', async () => {
    const { build } = await import('@test/helper')
    const app = await build()
    vi.spyOn(app.db.query.acquisitionChannel, 'findFirst').mockResolvedValue({
      createdAt: new Date(),
      enabled: true,
      id: 'channel-1',
      name: 'Test Channel',
      updatedAt: new Date(),
    })

    const response = await app.inject({
      body: { channelId: 'channel-1', fbp: 'fbp-test' },
      method: 'POST',
      url: '/api/v1/acquisition/touches',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toStrictEqual({
      channelId: 'channel-1',
      ok: true,
    })
    expect(response.headers['set-cookie']).toContain('vrf_acquisition=')
  })
})
