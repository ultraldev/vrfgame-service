import { floorBps } from '@/lib/money'
import { pfRangedInt } from '@/modules/game/fairness'

export const HILO_MIN_CARD = 1
export const HILO_MAX_CARD = 13
export const HILO_ONE_BPS = 10_000
export const HILO_MAX_MULTIPLIER_BPS = 10_000_000_000
export const HILO_MAX_MULTIPLIER_CENTI = HILO_MAX_MULTIPLIER_BPS / 100
export const HILO_MAX_ROUNDS = 200

export const HILO_DIRECTIONS = ['higher', 'lower', 'same'] as const
export type HiloDirection = (typeof HILO_DIRECTIONS)[number]
export type HiloRoundType = 'deal' | 'skip' | 'guess'

export interface HiloRound {
  card: number
  currentCard?: number
  direction?: HiloDirection
  nonce: number
  type: HiloRoundType
  won?: boolean
}

export interface HiloBetResult {
  cumulativeMultiplierBps: number
  cumulativeMultiplierCenti: number
  currentCard: number
  /**
   * Fair (house-edge-free) cumulative multiplier. The configured RTP is applied
   * exactly once to this value, so compounding steps never multiply the edge.
   */
  fairMultiplierBps?: number
  rounds: HiloRound[]
}

export function drawHiloCard(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  algorithmVersion?: number,
) {
  return pfRangedInt(serverSeed, clientSeed, nonce, 0, 13, algorithmVersion) + 1
}

export function availableDirections(card: number) {
  if (card === HILO_MIN_CARD) {
    return ['higher', 'same'] as const
  }
  if (card === HILO_MAX_CARD) {
    return ['lower', 'same'] as const
  }
  return ['higher', 'lower'] as const
}

export function isValidDirection(card: number, direction: HiloDirection) {
  return availableDirections(card).some((available) => available === direction)
}

export function winCount(card: number, direction: HiloDirection) {
  if (direction === 'same') {
    return 1
  }
  if (direction === 'higher') {
    return card === HILO_MIN_CARD ? HILO_MAX_CARD - 1 : HILO_MAX_CARD - card + 1
  }
  return card === HILO_MAX_CARD ? HILO_MAX_CARD - 1 : card
}

/**
 * Fair per-step multiplier: the reciprocal of the win probability expressed in
 * basis points. The house edge is deliberately not applied here; apply it once
 * on the accumulated multiplier with {@link applyHiloRtpBps}.
 */
export function getHiloMultiplierBps(card: number, direction: HiloDirection) {
  const count = winCount(card, direction)
  if (count <= 0) {
    return HILO_ONE_BPS
  }
  return Math.max(HILO_ONE_BPS, Math.floor((13 * HILO_ONE_BPS) / count))
}

export function applyHiloRtpBps(fairMultiplierBps: number, rtpBps: number) {
  return Math.max(
    HILO_ONE_BPS,
    Math.min(
      HILO_MAX_MULTIPLIER_BPS,
      Number(floorBps(BigInt(fairMultiplierBps), rtpBps)),
    ),
  )
}

export function compoundHiloMultiplierBps(
  cumulativeBps: number,
  roundBps: number,
) {
  return Math.min(
    HILO_MAX_MULTIPLIER_BPS,
    Math.floor((cumulativeBps * roundBps) / HILO_ONE_BPS),
  )
}

export function bpsToCenti(bps: number) {
  return Math.max(100, Math.floor(bps / 100))
}

export function readCumulativeMultiplierBps(result: {
  cumulativeMultiplierBps?: number
  cumulativeMultiplierCenti: number
}) {
  return (
    result.cumulativeMultiplierBps ?? result.cumulativeMultiplierCenti * 100
  )
}

export function readFairMultiplierBps(result: {
  cumulativeMultiplierBps?: number
  cumulativeMultiplierCenti: number
  fairMultiplierBps?: number
}) {
  const fair = result.fairMultiplierBps
  if (typeof fair === 'number' && fair > 0) {
    return fair
  }
  // Bets created before the fair multiplier was persisted already had the edge
  // folded into every step; treat the stored value as final.
  return readCumulativeMultiplierBps(result)
}

/**
 * The multiplier actually paid out. The configured RTP is applied once to the
 * fair cumulative multiplier, so a longer streak never compounds the edge.
 */
export function hiloPayableMultiplierBps(
  result: {
    cumulativeMultiplierBps?: number
    cumulativeMultiplierCenti: number
    fairMultiplierBps?: number
  },
  rtpBps: number,
) {
  if (typeof result.fairMultiplierBps === 'number') {
    return applyHiloRtpBps(result.fairMultiplierBps, rtpBps)
  }
  return readCumulativeMultiplierBps(result)
}

export function calculateHiloPayoutBps(amount: bigint, multiplierBps: number) {
  return (amount * BigInt(multiplierBps)) / 10_000n
}

export function canCashOutHilo(result: Pick<HiloBetResult, 'rounds'>) {
  return (
    result.rounds.length >= HILO_MAX_ROUNDS ||
    result.rounds.some((round) => round.type === 'guess' && round.won === true)
  )
}

export function didWin(
  currentCard: number,
  nextCard: number,
  direction: HiloDirection,
) {
  if (direction === 'same') {
    return nextCard === currentCard
  }
  if (direction === 'higher') {
    return currentCard === HILO_MIN_CARD
      ? nextCard > currentCard
      : nextCard >= currentCard
  }
  return currentCard === HILO_MAX_CARD
    ? nextCard < currentCard
    : nextCard <= currentCard
}
