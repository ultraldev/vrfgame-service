import { pfUint32 } from '@/modules/game/fairness'

export const PLINKO_ROWS = [8, 12, 16] as const
export type PlinkoRows = (typeof PLINKO_ROWS)[number]

export const PLINKO_RISKS = ['low', 'medium', 'high'] as const
export type PlinkoRisk = (typeof PLINKO_RISKS)[number]

export const PLINKO_DIRECTIONS = ['L', 'R'] as const
export type PlinkoDirection = (typeof PLINKO_DIRECTIONS)[number]

const PLINKO_MULTIPLIERS: Record<
  PlinkoRisk,
  Record<PlinkoRows, readonly number[]>
> = {
  high: {
    12: [50_000, 2400, 500, 150, 40, 30, 10, 30, 40, 150, 500, 2400, 50_000],
    16: [
      500_000, 10_000, 2000, 500, 200, 60, 50, 50, 50, 50, 50, 60, 200, 500,
      2000, 10_000, 500_000,
    ],
    8: [2000, 250, 120, 60, 40, 60, 120, 250, 2000],
  },
  low: {
    12: [5000, 1200, 500, 200, 100, 50, 20, 50, 100, 200, 500, 1200, 5000],
    16: [
      100_000, 5000, 1000, 300, 150, 100, 80, 70, 70, 70, 80, 100, 150, 300,
      1000, 5000, 100_000,
    ],
    8: [500, 180, 140, 80, 50, 80, 140, 180, 500],
  },
  medium: {
    12: [15_000, 2000, 500, 200, 90, 30, 20, 30, 90, 200, 500, 2000, 15_000],
    16: [
      250_000, 10_000, 2000, 500, 200, 70, 60, 60, 50, 60, 60, 70, 200, 500,
      2000, 10_000, 250_000,
    ],
    8: [1000, 250, 120, 70, 50, 70, 120, 250, 1000],
  },
}

function binomialCoefficient(n: number, k: number) {
  if (k < 0 || k > n) {
    return 0n
  }
  const normalized = Math.min(n - k, k)
  let result = 1n
  for (let index = 0; index < normalized; index += 1) {
    result = (result * BigInt(n - index)) / BigInt(index + 1)
  }
  return result
}

/**
 * Binomial probability of landing in each slot, in basis points, derived from
 * the row count. The sum is 10_000 by construction.
 */
/**
 * Exact expected multiplier in basis points, computed with integers. Rounding
 * each slot probability to basis points first loses the jackpot slot entirely
 * for 16 rows (its probability is below one basis point), which made the table
 * look 60 bps short of its real RTP.
 */
export function plinkoRtpBps(
  rows: PlinkoRows,
  _risk: PlinkoRisk,
  multipliers: readonly number[],
) {
  let numerator = 0n
  for (const [slot, multiplierCenti] of multipliers.entries()) {
    numerator += BigInt(multiplierCenti) * binomialCoefficient(rows, slot)
  }
  return Number((numerator * 100n) / 2n ** BigInt(rows))
}

/**
 * Bounded memo. The key space is finite (rows × risk × RTP basis points), but
 * the configured RTP is read per game row, so an operator experimenting with
 * many values could otherwise grow this map without limit. A plain cap is
 * enough: recomputing a table is cheap and deterministic.
 */
const MULTIPLIER_CACHE_LIMIT = 512
const multiplierCache = new Map<string, readonly number[]>()

/**
 * Returns the payout table for a configuration. The stored tables are tuned for
 * the RTP they already achieve, which is why they are only rescaled when a
 * different target is requested. Production call sites always pass the
 * configured `game.rtp` so a database-level RTP change takes effect.
 */
export function getPlinkoMultipliers(
  rows: PlinkoRows,
  risk: PlinkoRisk,
  rtpBps: number = plinkoRtpBps(rows, risk, PLINKO_MULTIPLIERS[risk][rows]),
) {
  const base = PLINKO_MULTIPLIERS[risk][rows]
  const target = Math.min(9999, Math.max(100, Math.round(rtpBps)))
  const key = `${rows}:${risk}:${target}`
  const cached = multiplierCache.get(key)
  if (cached) {
    return cached
  }

  const currentRtp = plinkoRtpBps(rows, risk, base)
  const scale = currentRtp > 0 ? target / currentRtp : 1
  const scaled =
    Math.round(scale * 1_000_000) === 1_000_000
      ? [...base]
      : base.map((multiplierCenti) =>
          Math.max(0, Math.floor(multiplierCenti * scale)),
        )
  if (scaled !== base) {
    // Flooring every entry loses a fraction of the target RTP. Push the
    // residual into the highest-paying slot (the jackpot, which carries the
    // smallest probability) so the expected value matches the configured RTP
    // instead of silently paying less than advertised.
    const residual = target - plinkoRtpBps(rows, risk, scaled)
    if (residual !== 0) {
      let jackpot = 0
      for (const [slot, multiplierCenti] of scaled.entries()) {
        if (multiplierCenti > (scaled[jackpot] ?? 0)) {
          jackpot = slot
        }
      }
      // Slot probability is C(rows, slot) / 2^rows. The tables are symmetric,
      // so the residual is absorbed by the whole jackpot pair at once; adjusting
      // a single slot would break the symmetry players can observe.
      const mirror = rows - jackpot
      const weight =
        mirror === jackpot
          ? binomialCoefficient(rows, jackpot)
          : binomialCoefficient(rows, jackpot) * 2n
      if (weight > 0n) {
        const numerator = BigInt(residual) * 2n ** BigInt(rows) * 100n
        const adjustment = Number(numerator / (weight * 10_000n))
        for (const slot of new Set([jackpot, mirror])) {
          scaled[slot] = Math.max(0, (scaled[slot] ?? 0) + adjustment)
        }
      }
    }
  }
  if (multiplierCache.size >= MULTIPLIER_CACHE_LIMIT) {
    multiplierCache.clear()
  }
  multiplierCache.set(key, scaled)
  return scaled
}

export function getPlinkoMultiplierCenti(
  rows: PlinkoRows,
  risk: PlinkoRisk,
  slotIndex: number,
  rtpBps: number = plinkoRtpBps(rows, risk, PLINKO_MULTIPLIERS[risk][rows]),
) {
  const multiplier = getPlinkoMultipliers(rows, risk, rtpBps)[slotIndex]
  if (multiplier === undefined) {
    throw new Error(`Invalid plinko slot: ${slotIndex}`)
  }
  return multiplier
}

export function generatePlinkoPath(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  rows: PlinkoRows,
) {
  const path: PlinkoDirection[] = []
  for (let row = 0; row < rows; row += 1) {
    path.push(
      pfUint32(serverSeed, clientSeed, nonce, row) % 2 === 0 ? 'L' : 'R',
    )
  }
  return path
}

export function plinkoSlotIndex(path: PlinkoDirection[]) {
  return path.filter((direction) => direction === 'R').length
}

export function calculatePlinkoPayout(amount: bigint, multiplierCenti: number) {
  return (amount * BigInt(multiplierCenti)) / 100n
}
