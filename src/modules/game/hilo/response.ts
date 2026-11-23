import { eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { formatAmount } from '@/lib/money'
import { parseStored } from '@/lib/stored'
import { getSeedById } from '@/modules/game/fairness'
import { formatMultiplierBps } from '@/modules/game/util'

import { HiloBetResultSchema } from './schema'
import type { HiloBetResult, HiloGameResponse, HiloGuessResult } from './schema'
import { availableDirections, readCumulativeMultiplierBps } from './util'

type GameBetRow = typeof schema.gameBet.$inferSelect
type HiloStatus = 'active' | 'lost' | 'cashed_out'

export function hiloStatus(value: string): HiloStatus {
  if (value === 'active' || value === 'lost' || value === 'cashed_out') {
    return value
  }
  throw new Error(`Unsupported hilo bet status: ${value}`)
}

export async function gameResponse(
  db: Pick<Db, 'query'>,
  bet: GameBetRow,
  balanceAfter: bigint,
  lockedBalanceAfter: bigint,
): Promise<HiloGameResponse> {
  const result = parseStored(
    HiloBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  const seed = await getSeedById(db, bet.seedId)
  const active = await db.query.currency.findFirst({
    where: eq(schema.currency.code, bet.currency),
  })
  if (!active) {
    throw new Error(`Currency missing for hilo bet: ${bet.currency}`)
  }

  return {
    amount: formatAmount(bet.amount, active.decimals),
    balanceAfter: formatAmount(balanceAfter, active.decimals),
    betId: bet.id,
    currency: bet.currency,
    currentCard: result.currentCard,
    directions: [...availableDirections(result.currentCard)],
    lockedBalanceAfter: formatAmount(lockedBalanceAfter, active.decimals),
    multiplier: formatMultiplierBps(readCumulativeMultiplierBps(result)),
    nextNonce: seed.nonce,
    rounds: result.rounds,
    serverSeedHash: seed.serverSeedHash,
    status: hiloStatus(bet.status),
  }
}

export function guessResponse(
  bet: GameBetRow,
  result: HiloBetResult,
  won: boolean,
  card: number,
  decimals: number,
  balanceAfter: bigint,
  lockedBalanceAfter: bigint,
): HiloGuessResult {
  const terminal = bet.status === 'lost' || bet.status === 'cashed_out'
  return {
    balanceAfter: formatAmount(balanceAfter, decimals),
    betId: bet.id,
    card,
    currentCard: result.currentCard,
    directions: [...availableDirections(result.currentCard)],
    lockedBalanceAfter: formatAmount(lockedBalanceAfter, decimals),
    multiplier: formatMultiplierBps(readCumulativeMultiplierBps(result)),
    payout: terminal ? formatAmount(bet.payout, decimals) : null,
    rounds: result.rounds,
    status: hiloStatus(bet.status),
    won,
  }
}
