import { badRequest } from '@/lib/domain-errors'

const BPS_DENOMINATOR = 10_000n

export function formatAmount(amount: bigint, decimals: number) {
  const negative = amount < 0n
  const absolute = negative ? -amount : amount
  const factor = 10n ** BigInt(decimals)
  const whole = absolute / factor
  const fraction = absolute % factor

  if (decimals === 0) {
    return negative ? `-${whole}` : whole.toString()
  }

  const fractionText = fraction
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/u, '')
    .padEnd(Math.min(2, decimals), '0')
  const formatted = `${whole}.${fractionText}`

  return negative ? `-${formatted}` : formatted
}

export function parseAmount(value: string, decimals: number) {
  const match = /^(?<whole>\d+)(?:\.(?<fraction>\d+))?$/u.exec(value.trim())
  const whole = match?.groups?.whole
  if (!whole) {
    throw badRequest('Invalid amount')
  }

  const fraction = match.groups?.fraction ?? ''
  if (fraction.length > decimals) {
    throw badRequest(`Amount supports at most ${decimals} decimal places`)
  }

  const factor = 10n ** BigInt(decimals)
  const fractionAmount = fraction ? BigInt(fraction.padEnd(decimals, '0')) : 0n
  return BigInt(whole) * factor + fractionAmount
}

const MINOR_AMOUNT_PATTERN = /^(?:0|[1-9]\d*)$/u

/**
 * Parses an amount that is already stored in minor units.
 *
 * Database-backed domain data must stay in this canonical representation.
 * Re-parsing it with `parseAmount` would scale it again by the currency's
 * decimals.
 */
export function parseMinorUnits(value: string) {
  const normalized = value.trim()
  if (!MINOR_AMOUNT_PATTERN.test(normalized)) {
    throw new Error('Invalid minor-unit amount')
  }
  return BigInt(normalized)
}

/**
 * Truncating basis-point share. Use when the platform keeps the remainder.
 */
export function floorBps(amount: bigint, bps: number) {
  if (amount === 0n || bps === 0) {
    return 0n
  }
  return (amount * BigInt(bps)) / BPS_DENOMINATOR
}

/**
 * Rounding-up basis-point share. Use for fees charged to the player so that a
 * non-zero rate never rounds down to a zero fee.
 */
export function ceilBps(amount: bigint, bps: number) {
  if (amount === 0n || bps === 0) {
    return 0n
  }
  const numerator = amount * BigInt(bps)
  return (numerator + BPS_DENOMINATOR - 1n) / BPS_DENOMINATOR
}

export function capAmount(amount: bigint, max: bigint | null) {
  return max !== null && amount > max ? max : amount
}

/**
 * Rescales a minor-unit amount between currency precisions, truncating toward
 * zero the same way PostgreSQL bigint division does.
 */
export function normalizeDecimals(
  amount: bigint,
  fromDecimals: number,
  toDecimals: number,
) {
  if (fromDecimals === toDecimals) {
    return amount
  }
  return fromDecimals < toDecimals
    ? amount * 10n ** BigInt(toDecimals - fromDecimals)
    : amount / 10n ** BigInt(fromDecimals - toDecimals)
}
