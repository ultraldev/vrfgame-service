import { and, desc, eq, inArray, lt, or } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import { formatAmount } from '@/lib/money'
import { decryptSeed } from '@/lib/seed-cipher'
import { getOrCreateActiveSeed, rotateSeed } from '@/modules/game/fairness'
import { getActiveGame } from '@/modules/game/service'
import { SETTLED_BET_STATUS } from '@/modules/game/util'

export interface GameHistoryQuery {
  cursor?: string
  limit: number
}

export type GameBetRow = typeof schema.gameBet.$inferSelect

export function gameSeedOperations(slug: string, label: string) {
  return {
    active: async (db: Db, config: AppConfig, userId: string) => {
      const game = await getActiveGame(db, slug, label)
      return getOrCreateActiveSeed(db, config, userId, game.id)
    },
    rotate: async (db: Db, config: AppConfig, userId: string) => {
      const game = await getActiveGame(db, slug, label)
      return rotateSeed(db, config, userId, game.id)
    },
  }
}

export function gameBetResponseBase(
  bet: GameBetRow,
  decimals: number,
  balanceAfter: bigint | undefined,
  label: string,
) {
  if (bet.status !== SETTLED_BET_STATUS) {
    throw new Error(`Unsupported ${label} bet status: ${bet.status}`)
  }
  return {
    amount: formatAmount(bet.amount, decimals),
    balanceAfter:
      balanceAfter === undefined ? null : formatAmount(balanceAfter, decimals),
    clientSeed: bet.clientSeed,
    createdAt: bet.createdAt.toISOString(),
    currency: bet.currency,
    id: bet.id,
    nonce: bet.nonce,
    payout: formatAmount(bet.payout, decimals),
    status: 'settled' as const,
    won: bet.payout > bet.amount,
  }
}

export async function listGameBets<T>(
  db: Db,
  userId: string,
  gameId: string,
  query: GameHistoryQuery,
  map: (bet: GameBetRow, decimals: number) => T,
  status = SETTLED_BET_STATUS,
) {
  const filters = [
    eq(schema.gameBet.userId, userId),
    eq(schema.gameBet.gameId, gameId),
    eq(schema.gameBet.status, status),
  ]

  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    const createdAt = new Date(cursor.createdAt)
    const cursorFilter = or(
      lt(schema.gameBet.createdAt, createdAt),
      and(
        eq(schema.gameBet.createdAt, createdAt),
        lt(schema.gameBet.id, cursor.id),
      ),
    )
    if (cursorFilter) {
      filters.push(cursorFilter)
    }
  }

  const rows = await db.query.gameBet.findMany({
    limit: query.limit + 1,
    orderBy: [desc(schema.gameBet.createdAt), desc(schema.gameBet.id)],
    where: and(...filters),
  })
  const { nextCursor, page } = pageFromRows(rows, query.limit)
  const codes = [...new Set(page.map((bet) => bet.currency))]
  const currencies = codes.length
    ? await db
        .select()
        .from(schema.currency)
        .where(inArray(schema.currency.code, codes))
    : []
  const decimals = new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )

  return {
    items: page.map((bet) => {
      const scale = decimals.get(bet.currency)
      if (scale === undefined) {
        throw new Error(`Currency missing for game bet ${bet.id}`)
      }
      return map(bet, scale)
    }),
    nextCursor,
  }
}

export function revealVerification<T extends Record<string, unknown>>(
  seed: {
    serverSeed: string
    serverSeedHash: string
    status: string
  },
  config: AppConfig,
  base: T,
) {
  if (seed.status !== 'revealed') {
    return {
      ...base,
      message: 'Server seed is not revealed yet',
      serverSeed: null,
    }
  }
  return {
    ...base,
    message: 'Verification data is complete',
    serverSeed: decryptSeed(seed.serverSeed, config),
  }
}
