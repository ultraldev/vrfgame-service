import { and, desc, eq, inArray, lt, ne, or, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import { formatAmount } from '@/lib/money'

import type { GameHistoryFilters } from './schema'

const FINISHED_STATUSES = ['settled', 'cashed_out', 'lost'] as const

async function currencyDecimals(db: Db, currencies: string[]) {
  const unique = [...new Set(currencies)]
  if (unique.length === 0) {
    return new Map<string, number>()
  }
  const rows = await db.query.currency.findMany({
    columns: { code: true, decimals: true },
    where: inArray(schema.currency.code, unique),
  })
  return new Map(rows.map((row) => [row.code, row.decimals]))
}

function gameIdForSlug(db: Db, slug: string) {
  return db.query.game.findFirst({
    columns: { id: true },
    where: eq(schema.game.slug, slug),
  })
}

function metadata(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

export async function listGameHistory(
  db: Db,
  userId: string,
  query: GameHistoryFilters,
) {
  let gameId: string | undefined
  if (query.game) {
    const game = await gameIdForSlug(db, query.game)
    if (!game) {
      return { items: [], nextCursor: null }
    }
    gameId = game.id
  }

  const cursor = query.cursor ? decodeCursor(query.cursor) : null
  const filters = [
    eq(schema.gameBet.userId, userId),
    ne(schema.gameBet.status, 'cancelled'),
    ...(gameId ? [eq(schema.gameBet.gameId, gameId)] : []),
    ...(query.currency
      ? [eq(schema.gameBet.currency, query.currency.toUpperCase())]
      : []),
    ...(cursor
      ? [
          or(
            lt(schema.gameBet.createdAt, new Date(cursor.createdAt)),
            and(
              eq(schema.gameBet.createdAt, new Date(cursor.createdAt)),
              lt(schema.gameBet.id, cursor.id),
            ),
          ),
        ]
      : []),
  ]
  const rows = await db.query.gameBet.findMany({
    limit: query.limit + 1,
    orderBy: [desc(schema.gameBet.createdAt), desc(schema.gameBet.id)],
    where: and(...filters),
    with: { game: { columns: { slug: true } } },
  })
  const { nextCursor, page } = pageFromRows(rows, query.limit)
  const decimals = await currencyDecimals(
    db,
    page.map((row) => row.currency),
  )
  return {
    items: page.map((row) => ({
      amount: formatAmount(row.amount, decimals.get(row.currency) ?? 0),
      betId: row.id,
      createdAt: row.createdAt.toISOString(),
      currency: row.currency,
      game: row.game.slug,
      metadata: metadata(row.result),
      payout: formatAmount(row.payout, decimals.get(row.currency) ?? 0),
      status: row.status,
    })),
    nextCursor,
  }
}

export async function getGameStatistics(db: Db, userId: string) {
  const rows = await db
    .select({
      bets: sql<number>`count(*)::int`,
      currency: schema.gameBet.currency,
      wagered: sql<string>`coalesce(sum(${schema.gameBet.amount}), 0)::text`,
      wins: sql<number>`count(*) filter (where ${schema.gameBet.payout} > ${schema.gameBet.amount})::int`,
    })
    .from(schema.gameBet)
    .where(
      and(
        eq(schema.gameBet.userId, userId),
        ne(schema.gameBet.status, 'cancelled'),
      ),
    )
    .groupBy(schema.gameBet.currency)

  const currencies = await db.query.currency.findMany({
    columns: { code: true, decimals: true, enabled: true },
  })
  const enabled = currencies
    .filter((currency) => currency.enabled)
    .toSorted((left, right) => left.code.localeCompare(right.code))
  const reportingCurrency = enabled[0]?.code ?? 'USDT'
  const decimals = enabled[0]?.decimals ?? 6
  const decimalsByCode = new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )
  let bets = 0
  let wins = 0
  let wagered = 0n
  for (const row of rows) {
    bets += row.bets
    wins += row.wins
    const amount = BigInt(row.wagered)
    const from = decimalsByCode.get(row.currency) ?? decimals
    if (from === decimals) {
      wagered += amount
    } else if (from < decimals) {
      wagered += amount * 10n ** BigInt(decimals - from)
    } else {
      wagered += amount / 10n ** BigInt(from - decimals)
    }
  }
  return {
    bets,
    decimals,
    reportingCurrency,
    wagered: wagered.toString(),
    wins,
  }
}

export async function listRecentBets(db: Db, limit: number) {
  const rows = await db
    .select({
      amount: schema.gameBet.amount,
      createdAt: schema.gameBet.createdAt,
      currency: schema.gameBet.currency,
      game: schema.game.slug,
      id: schema.gameBet.id,
      image: schema.user.image,
      name: schema.user.name,
      payout: schema.gameBet.payout,
    })
    .from(schema.gameBet)
    .innerJoin(schema.game, eq(schema.game.id, schema.gameBet.gameId))
    .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
    .where(inArray(schema.gameBet.status, [...FINISHED_STATUSES]))
    .orderBy(desc(schema.gameBet.createdAt), desc(schema.gameBet.id))
    .limit(limit)
  const decimals = await currencyDecimals(
    db,
    rows.map((row) => row.currency),
  )
  return {
    items: rows.map((row) => ({
      amount: formatAmount(row.amount, decimals.get(row.currency) ?? 0),
      createdAt: row.createdAt.toISOString(),
      currency: row.currency,
      game: row.game,
      id: row.id,
      payout: formatAmount(row.payout, decimals.get(row.currency) ?? 0),
      user: { avatarUrl: row.image, name: row.name },
      won: row.payout > row.amount,
    })),
  }
}
