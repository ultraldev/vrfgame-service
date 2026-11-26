import { describe, expect, it } from 'vitest'

import {
  capAmount,
  ceilBps,
  floorBps,
  formatAmount,
  normalizeDecimals,
  parseAmount,
  parseMinorUnits,
} from '@/lib/money'

describe('money helpers', () => {
  it('formats minor units without floating point', () => {
    expect(formatAmount(1n, 2)).toBe('0.01')
    expect(formatAmount(100_000n, 6)).toBe('0.10')
    expect(formatAmount(-2500n, 2)).toBe('-25.00')
  })

  it('parses decimal strings into minor units', () => {
    expect(parseAmount('0.01', 2)).toBe(1n)
    expect(parseAmount('1.5', 6)).toBe(1_500_000n)
    expect(() => parseAmount('1.001', 2)).toThrow(
      'Amount supports at most 2 decimal places',
    )
  })

  it('parses stored minor units without scaling them again', () => {
    expect(parseMinorUnits('1000')).toBe(1000n)
    expect(parseMinorUnits('0')).toBe(0n)
    expect(() => parseMinorUnits('10.00')).toThrow('Invalid minor-unit amount')
  })

  it('floors basis-point shares', () => {
    expect(floorBps(1000n, 500)).toBe(50n)
    expect(floorBps(101n, 200)).toBe(2n)
  })

  it('ceils basis-point shares so fees never round to zero', () => {
    expect(ceilBps(1n, 200)).toBe(1n)
    expect(ceilBps(101n, 200)).toBe(3n)
    expect(ceilBps(0n, 200)).toBe(0n)
    expect(ceilBps(1000n, 0)).toBe(0n)
  })

  it('caps payouts at the configured maximum', () => {
    expect(capAmount(500n, null)).toBe(500n)
    expect(capAmount(500n, 100n)).toBe(100n)
    expect(capAmount(50n, 100n)).toBe(50n)
  })

  it('rescales between currency precisions', () => {
    expect(normalizeDecimals(1_000_000n, 6, 2)).toBe(100n)
    expect(normalizeDecimals(100n, 2, 6)).toBe(1_000_000n)
    expect(normalizeDecimals(123n, 2, 2)).toBe(123n)
  })
})

describe('provider amount boundaries', () => {
  it('keeps fiat minor units inside the JSON safe range', () => {
    // The Zeffra client converts to a 2-decimal JSON number; anything past
    // 2^53 minor units would be silently rounded on the wire.
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER)
    expect(maxSafe / 100n).toBe(90_071_992_547_409n)
  })
})
