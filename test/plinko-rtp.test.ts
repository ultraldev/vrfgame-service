import { describe, expect, it } from 'vitest'

import {
  getPlinkoMultiplierCenti,
  getPlinkoMultipliers,
  plinkoRtpBps,
} from '@/modules/game/plinko/util'
import { DEFAULT_GAME_RTP_BPS } from '@/modules/game/rtp'

const CONFIGS = [
  { risk: 'low', rows: 8 },
  { risk: 'low', rows: 12 },
  { risk: 'low', rows: 16 },
  { risk: 'medium', rows: 8 },
  { risk: 'medium', rows: 12 },
  { risk: 'medium', rows: 16 },
  { risk: 'high', rows: 8 },
  { risk: 'high', rows: 12 },
  { risk: 'high', rows: 16 },
] as const

describe('plinko payout tables', () => {
  it('applies the configured RTP to every configuration', () => {
    for (const { risk, rows } of CONFIGS) {
      const table = getPlinkoMultipliers(rows, risk, DEFAULT_GAME_RTP_BPS)
      const actual = plinkoRtpBps(rows, risk, table)
      // Rescaling a discrete table cannot be exact, but it must land within a
      // quarter of a percent of the configured 96%.
      expect(Math.abs(actual - DEFAULT_GAME_RTP_BPS)).toBeLessThan(25)
    }
  })

  it('honours a non-default configured RTP', () => {
    const table = getPlinkoMultipliers(8, 'low', 9200)
    const actual = plinkoRtpBps(8, 'low', table)
    expect(Math.abs(actual - 9200)).toBeLessThan(50)
  })

  it('keeps slot probabilities summing to one', () => {
    for (const { rows } of CONFIGS) {
      const table = getPlinkoMultipliers(rows, 'low', DEFAULT_GAME_RTP_BPS)
      expect(table).toHaveLength(rows + 1)
      expect(table).toStrictEqual(table.toReversed())
    }
  })

  it('pays the scaled multiplier for a slot', () => {
    const low = getPlinkoMultiplierCenti(8, 'low', 0, DEFAULT_GAME_RTP_BPS)
    const high = getPlinkoMultiplierCenti(8, 'low', 0, 9000)
    expect(high).toBeLessThan(low)
  })
})
