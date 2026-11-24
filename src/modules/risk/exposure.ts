import { randomUUID } from 'node:crypto'

import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'

const FALLBACK_PAYOUT_MULTIPLE = 10n
const EXPOSURE_RETENTION_MS = 30 * 86_400_000
const ACTIVE_CRYPTO_WITHDRAWAL_STATUSES = [
  'pending_review',
  'queued',
  'submitting',
  'submit_unconfirmed',
  'processing',
  'pending_approval',
] as const
const ACTIVE_FIAT_PAYOUT_STATUSES = [
  'pending_review',
  'queued',
  'submitting',
  'submit_unconfirmed',
  'processing',
  'pending_approval',
] as const

interface CurrencyExposure {
  activeBets: bigint
  lockedBalance: bigint
  lockedForBets: bigint
  lockedForWithdrawals: bigint
  lockedOther: bigint
  netExposure: bigint
  potentialPayout: bigint
}

function addAmount(map: Map<string, bigint>, currency: string, amount: bigint) {
  map.set(currency, (map.get(currency) ?? 0n) + amount)
}

function minAmount(left: bigint, right: bigint) {
  return left < right ? left : right
}

export async function takeExposureSnapshot(db: Db, requestedCurrency?: string) {
  const reporting = await findCurrency(db, requestedCurrency)
  const [lockedRows, activeBetRows, cryptoWithdrawalRows, fiatPayoutRows] =
    await Promise.all([
      db
        .select({
          currency: schema.wallet.currency,
          locked: sql<string>`coalesce(sum(${schema.wallet.lockedBalance}), 0)::text`,
        })
        .from(schema.wallet)
        .groupBy(schema.wallet.currency),
      db
        .select({
          activeBets: sql<string>`coalesce(sum(${schema.gameBet.amount}), 0)::text`,
          currency: schema.gameBet.currency,
          potentialPayout: sql<string>`coalesce(sum(coalesce(${schema.gameRiskLimit.maxPayout}, ${schema.gameBet.amount} * ${FALLBACK_PAYOUT_MULTIPLE})), 0)::text`,
        })
        .from(schema.gameBet)
        .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
        .leftJoin(
          schema.gameRiskLimit,
          and(
            eq(schema.gameRiskLimit.gameId, schema.gameBet.gameId),
            eq(schema.gameRiskLimit.currency, schema.gameBet.currency),
            eq(schema.gameRiskLimit.enabled, true),
          ),
        )
        .where(
          and(
            eq(schema.gameBet.status, 'active'),
            eq(schema.user.fundMode, 'real'),
          ),
        )
        .groupBy(schema.gameBet.currency),
      db
        .select({
          currency: schema.cryptoWithdrawal.currencyCode,
          locked: sql<string>`coalesce(sum(${schema.cryptoWithdrawal.amount}), 0)::text`,
        })
        .from(schema.cryptoWithdrawal)
        .where(
          inArray(schema.cryptoWithdrawal.status, [
            ...ACTIVE_CRYPTO_WITHDRAWAL_STATUSES,
          ]),
        )
        .groupBy(schema.cryptoWithdrawal.currencyCode),
      db
        .select({
          currency: schema.fiatOrder.currencyCode,
          locked: sql<string>`coalesce(sum(${schema.fiatOrder.amount}), 0)::text`,
        })
        .from(schema.fiatOrder)
        .where(
          and(
            eq(schema.fiatOrder.type, 'payout'),
            inArray(schema.fiatOrder.status, [...ACTIVE_FIAT_PAYOUT_STATUSES]),
          ),
        )
        .groupBy(schema.fiatOrder.currencyCode),
    ])

  const lockedBalance = new Map<string, bigint>()
  const activeBets = new Map<string, bigint>()
  const potentialPayout = new Map<string, bigint>()
  const withdrawalLocks = new Map<string, bigint>()
  for (const row of lockedRows) {
    addAmount(lockedBalance, row.currency, BigInt(row.locked))
  }
  for (const row of activeBetRows) {
    addAmount(activeBets, row.currency, BigInt(row.activeBets))
    addAmount(potentialPayout, row.currency, BigInt(row.potentialPayout))
  }
  for (const row of [...cryptoWithdrawalRows, ...fiatPayoutRows]) {
    addAmount(withdrawalLocks, row.currency, BigInt(row.locked))
  }

  const codes = new Set([
    ...lockedBalance.keys(),
    ...activeBets.keys(),
    ...potentialPayout.keys(),
    ...withdrawalLocks.keys(),
  ])
  const byCurrency = new Map<string, CurrencyExposure>()
  for (const code of codes) {
    const locked = lockedBalance.get(code) ?? 0n
    const active = activeBets.get(code) ?? 0n
    const potential = potentialPayout.get(code) ?? 0n
    const lockedForBets = minAmount(locked, active)
    const remaining = locked - lockedForBets
    const lockedForWithdrawals = minAmount(
      remaining,
      withdrawalLocks.get(code) ?? 0n,
    )
    const lockedOther = remaining - lockedForWithdrawals
    byCurrency.set(code, {
      activeBets: active,
      lockedBalance: locked,
      lockedForBets,
      lockedForWithdrawals,
      lockedOther,
      netExposure: lockedForWithdrawals + lockedOther + potential,
      potentialPayout: potential,
    })
  }

  const reported = byCurrency.get(reporting.code) ?? {
    activeBets: 0n,
    lockedBalance: 0n,
    lockedForBets: 0n,
    lockedForWithdrawals: 0n,
    lockedOther: 0n,
    netExposure: 0n,
    potentialPayout: 0n,
  }
  const [created] = await db
    .insert(schema.platformExposure)
    .values({
      currencyBreakdown: {
        byCurrency: Object.fromEntries(
          [...byCurrency.entries()].map(([currency, figures]) => [
            currency,
            {
              activeBets: figures.activeBets.toString(),
              lockedBalance: figures.lockedBalance.toString(),
              lockedForBets: figures.lockedForBets.toString(),
              lockedForWithdrawals: figures.lockedForWithdrawals.toString(),
              lockedOther: figures.lockedOther.toString(),
              netExposure: figures.netExposure.toString(),
              potentialPayout: figures.potentialPayout.toString(),
            },
          ]),
        ),
        reportingCurrency: reporting.code,
      },
      id: randomUUID(),
      netExposure: reported.netExposure,
      totalActiveBets: reported.activeBets,
      totalLockedBalance: reported.lockedBalance,
      totalLockedForBets: reported.lockedForBets,
      totalLockedForWithdrawals: reported.lockedForWithdrawals,
      totalLockedOther: reported.lockedOther,
      totalPotentialPayout: reported.potentialPayout,
    })
    .returning()
  if (!created) {
    throw new Error('Failed to create exposure snapshot')
  }
  await db
    .delete(schema.platformExposure)
    .where(
      lt(
        schema.platformExposure.snapshotAt,
        new Date(Date.now() - EXPOSURE_RETENTION_MS),
      ),
    )
  return created
}

export function latestExposure(db: Db) {
  return db.query.platformExposure.findFirst({
    orderBy: (table, { desc }) => [desc(table.snapshotAt)],
  })
}

export async function exposureHistory(
  db: Db,
  query: { from?: string; page: number; pageSize: number; to?: string },
) {
  const filters = []
  if (query.from) {
    filters.push(gte(schema.platformExposure.snapshotAt, new Date(query.from)))
  }
  if (query.to) {
    filters.push(lt(schema.platformExposure.snapshotAt, new Date(query.to)))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db.query.platformExposure.findMany({
      limit: query.pageSize,
      offset: (query.page - 1) * query.pageSize,
      orderBy: (table, { desc }) => [desc(table.snapshotAt)],
      where,
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.platformExposure)
      .where(where),
  ])
  return { rows, total: counted?.total ?? 0 }
}
