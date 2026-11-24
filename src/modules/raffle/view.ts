import { and, eq, inArray, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { formatAmount, parseAmount } from '@/lib/money'
import { decryptSeed } from '@/lib/seed-cipher'

import { requireRound } from './context'
import type { RaffleRoundRow, RaffleSkuRow } from './context'
import type { RaffleEntryResponse } from './schema'
import {
  raffleOutcome,
  RAFFLE_SHARE_PRICE,
  raffleWinProbabilityBps,
} from './util'

type RaffleEntryRow = typeof schema.raffleEntry.$inferSelect

export async function loadCurrencyDecimals(db: Db, codes: string[]) {
  const unique = [...new Set(codes)]
  const decimals = new Map<string, number>()
  if (unique.length === 0) {
    return decimals
  }
  const rows = await db
    .select({ code: schema.currency.code, decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(inArray(schema.currency.code, unique))
  for (const row of rows) {
    decimals.set(row.code, row.decimals)
  }
  return decimals
}

/** The viewer's share count for many rounds in one query. */
export async function loadMyShares(
  db: Db,
  userId: string | undefined,
  skuIds: string[],
) {
  const shares = new Map<string, number>()
  if (!userId || skuIds.length === 0) {
    return shares
  }
  const rows = await db
    .select({
      roundId: schema.raffleEntry.roundId,
      shares: sql<number>`coalesce(sum(${schema.raffleEntry.shareCount}), 0)::int`,
    })
    .from(schema.raffleEntry)
    .innerJoin(
      schema.raffleRound,
      eq(schema.raffleRound.id, schema.raffleEntry.roundId),
    )
    .where(
      and(
        inArray(schema.raffleRound.skuId, skuIds),
        eq(schema.raffleEntry.userId, userId),
      ),
    )
    .groupBy(schema.raffleEntry.roundId)
  for (const row of rows) {
    shares.set(row.roundId, Number(row.shares))
  }
  return shares
}

async function myShares(db: Db, roundId: string, userId?: string) {
  if (!userId) {
    return { shares: 0 }
  }
  const [row] = await db
    .select({
      shares: sql<number>`coalesce(sum(${schema.raffleEntry.shareCount}), 0)::int`,
    })
    .from(schema.raffleEntry)
    .where(
      and(
        eq(schema.raffleEntry.roundId, roundId),
        eq(schema.raffleEntry.userId, userId),
      ),
    )
  return { shares: Number(row?.shares ?? 0) }
}

/**
 * Optional pre-loaded context for list endpoints.
 *
 * `publicRound` needs the currency's decimals and the viewer's share count.
 * Rendering a list used to resolve both per round, so a 20-item page issued
 * roughly 140 queries. Callers that render many rounds pass the batch-loaded
 * maps instead, and single-round callers keep the per-round lookups.
 */
export interface PublicRoundContext {
  decimals?: Map<string, number>
  shares?: Map<string, number>
}

export async function publicRound(
  db: Db,
  config: AppConfig,
  round: RaffleRoundRow,
  userId?: string,
  context: PublicRoundContext = {},
) {
  const cachedDecimals = context.decimals?.get(round.payoutCurrency)
  const cachedShares = context.shares?.get(round.id)
  const [active, mine] = await Promise.all([
    cachedDecimals === undefined
      ? findCurrency(db, round.payoutCurrency)
      : Promise.resolve({ decimals: cachedDecimals }),
    cachedShares === undefined
      ? myShares(db, round.id, userId)
      : Promise.resolve({ shares: cachedShares }),
  ])
  const revealed = round.status === 'settled' || round.status === 'voided'
  const outcome = raffleOutcome({
    myShares: mine.shares,
    status: round.status,
    userId,
    winnerUserId: revealed ? round.winnerUserId : null,
  })

  return {
    capacity: round.capacity,
    currency: round.payoutCurrency,
    decimals: active.decimals,
    earlyWindowSec: round.earlyWindowSec,
    endsAt: round.endsAt.toISOString(),
    id: round.id,
    myOutcome: outcome,
    myShares: mine.shares,
    payoutAmount: formatAmount(round.payoutAmount, active.decimals),
    roundNumber: round.roundNumber,
    serverSeed:
      revealed && round.serverSeed
        ? decryptSeed(round.serverSeed, config)
        : null,
    serverSeedHash: round.serverSeedHash,
    sharePrice: formatAmount(round.sharePrice, active.decimals),
    sold: round.sold,
    startsAt: round.startsAt.toISOString(),
    status: round.status,
    tauBps: round.tauBps,
    tauEarlyBps: round.tauEarlyBps,
    winProbabilityBps: raffleWinProbabilityBps(mine.shares, round.capacity),
    winnerIsPlatform: revealed ? round.winnerIsPlatform : false,
    winningNumber: revealed ? round.winningNumber : null,
  }
}

export async function raffleItem(
  db: Db,
  config: AppConfig,
  sku: RaffleSkuRow,
  round: RaffleRoundRow | null,
  lastRound: RaffleRoundRow | null,
  userId?: string,
  context: PublicRoundContext = {},
) {
  const cachedDecimals = context.decimals?.get(sku.payoutCurrency)
  const active =
    cachedDecimals === undefined
      ? await findCurrency(db, sku.payoutCurrency)
      : { decimals: cachedDecimals }
  return {
    category: sku.category,
    currency: sku.payoutCurrency,
    decimals: active.decimals,
    description: sku.description,
    imageUrl: sku.imageUrl,
    lastRound: lastRound
      ? await publicRound(db, config, lastRound, userId, context)
      : null,
    name: sku.name,
    payoutAmount: formatAmount(sku.payoutAmount, active.decimals),
    round: round ? await publicRound(db, config, round, userId, context) : null,
    sharePrice: formatAmount(
      parseAmount(RAFFLE_SHARE_PRICE, active.decimals),
      active.decimals,
    ),
    skuId: sku.id,
    slug: sku.slug,
    sortOrder: sku.sortOrder,
    tag: sku.tag,
  }
}

export async function entryResponse(
  db: Db,
  config: AppConfig,
  entry: RaffleEntryRow,
  balanceAfter: bigint,
): Promise<RaffleEntryResponse> {
  const round = await requireRound(db, entry.roundId)
  const active = await findCurrency(db, entry.currency)
  return {
    amount: formatAmount(entry.amount, active.decimals),
    balanceAfter: formatAmount(balanceAfter, active.decimals),
    entryId: entry.id,
    round: await publicRound(db, config, round, entry.userId),
    shares: entry.shareCount,
  }
}
