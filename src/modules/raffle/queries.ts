import { and, asc, desc, eq, ilike, inArray, lt, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import { notFound } from '@/lib/domain-errors'
import { formatAmount } from '@/lib/money'
import { decryptSeed } from '@/lib/seed-cipher'
import { pfRangedInt } from '@/modules/game/fairness'

import { requireRound, requireSku } from './context'
import type {
  RaffleHistoryFilters,
  RaffleHistoryResponse,
  RaffleListFilters,
} from './schema'
import {
  loadCurrencyDecimals,
  loadMyShares,
  publicRound,
  raffleItem,
} from './view'
import type { PublicRoundContext } from './view'

export async function listRaffles(
  db: Db,
  config: AppConfig,
  query: RaffleListFilters,
  userId?: string,
) {
  const filters: SQL[] = [eq(schema.raffleSku.status, 'active')]
  if (query.category) {
    filters.push(eq(schema.raffleSku.category, query.category))
  }
  if (query.search) {
    const pattern = `%${query.search}%`
    const search = or(
      ilike(schema.raffleSku.name, pattern),
      ilike(schema.raffleSku.slug, pattern),
    )
    if (search) {
      filters.push(search)
    }
  }
  const skus = await db.query.raffleSku.findMany({
    limit: query.limit,
    orderBy: [schema.raffleSku.sortOrder, schema.raffleSku.slug],
    where: and(...filters),
  })
  if (skus.length === 0) {
    return { items: [] }
  }

  // Two round queries for the whole page instead of two per sku.
  const [roundRows, decimals, shares] = await Promise.all([
    db.query.raffleRound.findMany({
      orderBy: [
        asc(schema.raffleRound.skuId),
        desc(schema.raffleRound.roundNumber),
      ],
      where: and(
        inArray(
          schema.raffleRound.skuId,
          skus.map((sku) => sku.id),
        ),
        inArray(schema.raffleRound.status, [
          'open',
          'drawing',
          'settled',
          'voided',
        ]),
      ),
    }),
    loadCurrencyDecimals(
      db,
      skus.map((sku) => sku.payoutCurrency),
    ),
    loadMyShares(
      db,
      userId,
      skus.map((sku) => sku.id),
    ),
  ])

  const context: PublicRoundContext = { decimals, shares }
  const items = skus.map((sku) => {
    const skuRounds = roundRows.filter((round) => round.skuId === sku.id)
    return {
      last:
        skuRounds.find(
          (round) => round.status === 'settled' || round.status === 'voided',
        ) ?? null,
      open:
        skuRounds.find(
          (round) => round.status === 'open' || round.status === 'drawing',
        ) ?? null,
      sku,
    }
  })

  return {
    items: await Promise.all(
      items.map(({ last, open, sku }) =>
        raffleItem(db, config, sku, open, last, userId, context),
      ),
    ),
  }
}

export async function getRaffle(
  db: Db,
  config: AppConfig,
  slug: string,
  userId?: string,
) {
  const sku = await requireSku(db, slug)
  if (sku.status !== 'active') {
    throw notFound('Raffle not found')
  }
  const rounds = await db.query.raffleRound.findMany({
    limit: 2,
    orderBy: [desc(schema.raffleRound.roundNumber)],
    where: eq(schema.raffleRound.skuId, sku.id),
  })
  const current =
    rounds.find(
      (round) => round.status === 'open' || round.status === 'drawing',
    ) ?? null
  const last = rounds.find((round) => round.id !== current?.id) ?? null
  return raffleItem(db, config, sku, current, last, userId)
}

export async function listRaffleHistory(
  db: Db,
  config: AppConfig,
  userId: string,
  query: RaffleHistoryFilters,
): Promise<RaffleHistoryResponse> {
  const filters: SQL[] = [eq(schema.raffleEntry.userId, userId)]
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    const createdAt = new Date(cursor.createdAt)
    const condition = or(
      lt(schema.raffleEntry.createdAt, createdAt),
      and(
        eq(schema.raffleEntry.createdAt, createdAt),
        lt(schema.raffleEntry.id, cursor.id),
      ),
    )
    if (condition) {
      filters.push(condition)
    }
  }
  const rows = await db.query.raffleEntry.findMany({
    limit: query.limit + 1,
    orderBy: [desc(schema.raffleEntry.createdAt), desc(schema.raffleEntry.id)],
    where: and(...filters),
  })
  const { nextCursor, page } = pageFromRows(rows, query.limit)
  const items = []
  for (const entry of page) {
    const [round, active] = await Promise.all([
      requireRound(db, entry.roundId),
      findCurrency(db, entry.currency),
    ])
    const sku = await requireSku(db, round.skuId)
    const detail = await publicRound(db, config, round, userId)
    const outcome = detail.myOutcome === 'none' ? 'lost' : detail.myOutcome
    items.push({
      amount: formatAmount(entry.amount, active.decimals),
      createdAt: entry.createdAt.toISOString(),
      currency: entry.currency,
      entryId: entry.id,
      outcome:
        outcome === 'open' ||
        outcome === 'won' ||
        outcome === 'lost' ||
        outcome === 'voided'
          ? outcome
          : 'lost',
      round: detail,
      shares: entry.shareCount,
      skuId: sku.id,
      slug: sku.slug,
    })
  }
  return {
    items,
    nextCursor,
  }
}

export async function verifyRaffleRound(
  db: Db,
  config: AppConfig,
  roundId: string,
) {
  const round = await requireRound(db, roundId)
  const revealed = round.status === 'settled'
  const expectedWinningNumber =
    revealed && round.serverSeed && round.sold > 0
      ? pfRangedInt(
          decryptSeed(round.serverSeed, config),
          round.id,
          0,
          0,
          round.sold,
          round.fairnessAlgorithmVersion,
        ) + 1
      : null
  let message = 'Round has not been drawn yet'
  if (round.status === 'voided') {
    message = 'Round was voided and entries were refunded'
  } else if (revealed) {
    message = 'Verification data is complete'
  }
  return {
    capacity: round.capacity,
    expectedWinningNumber,
    message,
    roundId: round.id,
    serverSeed:
      (round.status === 'settled' || round.status === 'voided') &&
      round.serverSeed
        ? decryptSeed(round.serverSeed, config)
        : null,
    serverSeedHash: round.serverSeedHash,
    sold: round.sold,
    status: round.status,
    valid:
      expectedWinningNumber === null
        ? null
        : expectedWinningNumber === round.winningNumber,
    winningNumber: round.winningNumber,
  }
}
