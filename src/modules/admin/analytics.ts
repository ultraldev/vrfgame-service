import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { currency as findCurrency } from '@/lib/currency'
import { formatAmount, normalizeDecimals } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'

const PREFIX = `${API_PREFIX}/admin/dashboard`
const failures = resourceFailures
const SETTLED_BET_STATUSES = ['settled', 'cashed_out', 'lost'] as const
const RETENTION_COHORT_DAYS = 7
const DAY_MS = 86_400_000

export const AdminDashboardAnalyticsQuery = z.object({
  currency: z.string().trim().min(1).max(16).optional(),
})

export const AdminDashboardAnalytics = z.object({
  games: z.array(
    z.object({
      betAmount: z.string(),
      gameId: z.string(),
      ggr: z.string(),
      losses: z.number().int().nonnegative(),
      name: z.string(),
      players: z.number().int().nonnegative(),
      wins: z.number().int().nonnegative(),
    }),
  ),
  generatedAt: z.iso.datetime(),
  money: z.object({
    deposits: z.string(),
    netCashFlow: z.string(),
    pendingWithdrawals: z.number().int().nonnegative(),
    withdrawals: z.string(),
  }),
  operations: z.object({
    arpu: z.string(),
    betAmount: z.string(),
    bettors: z.number().int().nonnegative(),
    nextDayRetention: z.number().nonnegative(),
    sevenDayRetention: z.number().nonnegative(),
  }),
  reportingCurrency: z.string(),
  users: z.object({
    activeTrend: z.array(
      z.object({
        date: z.iso.date(),
        users: z.number().int().nonnegative(),
      }),
    ),
    newUsers: z.number().int().nonnegative(),
  }),
})

z.globalRegistry.add(AdminDashboardAnalytics, {
  id: 'AdminDashboardAnalytics',
})

interface AmountRow {
  amount: string
  currency: string
}

interface GameAmountRow extends AmountRow {
  gameId: string
  losses: number
  name: string
  payout: string
  players: number
  wins: number
}

interface GameAggregate {
  betAmount: bigint
  gameId: string
  losses: number
  name: string
  payout: bigint
  players: number
  wins: number
}

function startOfUtcDay(date = new Date()) {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  )
}

function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * DAY_MS)
}

function dayKey(date: Date) {
  return date.toISOString().slice(0, 10)
}

function normalizeRows(
  rows: AmountRow[],
  decimals: Map<string, number>,
  reportingDecimals: number,
) {
  return rows.reduce(
    (sum, row) =>
      sum +
      normalizeDecimals(
        BigInt(row.amount),
        decimals.get(row.currency) ?? reportingDecimals,
        reportingDecimals,
      ),
    0n,
  )
}

function percent(numerator: number, denominator: number) {
  return denominator ? Number(((numerator / denominator) * 100).toFixed(2)) : 0
}

async function moneyAnalytics(
  db: Db,
  dayStart: Date,
  dayEnd: Date,
  decimals: Map<string, number>,
  reportingDecimals: number,
) {
  const [
    cryptoDeposits,
    fiatDeposits,
    cryptoWithdrawals,
    fiatWithdrawals,
    pendingCrypto,
    pendingFiat,
  ] = await Promise.all([
    db
      .select({
        amount: sql<string>`coalesce(sum(coalesce(${schema.cryptoDeposit.actualAmount}, ${schema.cryptoDeposit.expectedAmount})), 0)::text`,
        currency: schema.cryptoDeposit.currencyCode,
      })
      .from(schema.cryptoDeposit)
      .where(
        and(
          eq(schema.cryptoDeposit.status, 'succeeded'),
          gte(schema.cryptoDeposit.createdAt, dayStart),
          lt(schema.cryptoDeposit.createdAt, dayEnd),
        ),
      )
      .groupBy(schema.cryptoDeposit.currencyCode),
    db
      .select({
        amount: sql<string>`coalesce(sum(${schema.fiatOrder.amount}), 0)::text`,
        currency: schema.fiatOrder.currencyCode,
      })
      .from(schema.fiatOrder)
      .where(
        and(
          eq(schema.fiatOrder.type, 'deposit'),
          eq(schema.fiatOrder.status, 'succeeded'),
          gte(schema.fiatOrder.createdAt, dayStart),
          lt(schema.fiatOrder.createdAt, dayEnd),
        ),
      )
      .groupBy(schema.fiatOrder.currencyCode),
    db
      .select({
        amount: sql<string>`coalesce(sum(${schema.cryptoWithdrawal.amount}), 0)::text`,
        currency: schema.cryptoWithdrawal.currencyCode,
      })
      .from(schema.cryptoWithdrawal)
      .where(
        and(
          eq(schema.cryptoWithdrawal.status, 'succeeded'),
          gte(schema.cryptoWithdrawal.createdAt, dayStart),
          lt(schema.cryptoWithdrawal.createdAt, dayEnd),
        ),
      )
      .groupBy(schema.cryptoWithdrawal.currencyCode),
    db
      .select({
        amount: sql<string>`coalesce(sum(${schema.fiatOrder.amount}), 0)::text`,
        currency: schema.fiatOrder.currencyCode,
      })
      .from(schema.fiatOrder)
      .where(
        and(
          eq(schema.fiatOrder.type, 'payout'),
          eq(schema.fiatOrder.status, 'succeeded'),
          gte(schema.fiatOrder.createdAt, dayStart),
          lt(schema.fiatOrder.createdAt, dayEnd),
        ),
      )
      .groupBy(schema.fiatOrder.currencyCode),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.cryptoWithdrawal)
      .where(eq(schema.cryptoWithdrawal.status, 'pending_review')),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.fiatOrder)
      .where(
        and(
          eq(schema.fiatOrder.type, 'payout'),
          eq(schema.fiatOrder.status, 'pending_review'),
        ),
      ),
  ])
  const deposits = normalizeRows(
    [...cryptoDeposits, ...fiatDeposits],
    decimals,
    reportingDecimals,
  )
  const withdrawals = normalizeRows(
    [...cryptoWithdrawals, ...fiatWithdrawals],
    decimals,
    reportingDecimals,
  )
  return {
    deposits: formatAmount(deposits, reportingDecimals),
    netCashFlow: formatAmount(deposits - withdrawals, reportingDecimals),
    pendingWithdrawals:
      (pendingCrypto[0]?.total ?? 0) + (pendingFiat[0]?.total ?? 0),
    withdrawals: formatAmount(withdrawals, reportingDecimals),
  }
}

async function retentionRate(db: Db, utcTodayStart: Date, dayOffset: number) {
  const end = addDays(utcTodayStart, -dayOffset)
  const start = addDays(end, -RETENTION_COHORT_DAYS)
  const result = await db.execute(sql`
    select count(*)::int as total,
      count(*) filter (where exists (
        select 1 from ${schema.gameBet} b
        where b.user_id = u.id
          and b.created_at::date = u.created_at::date + ${dayOffset}::int
      ) or exists (
        select 1 from ${schema.caseOpen} o
        where o.user_id = u.id
          and o.created_at::date = u.created_at::date + ${dayOffset}::int
      ))::int as retained
    from ${schema.user} u
    where u.fund_mode = 'real'
      and u.created_at >= ${start}
      and u.created_at < ${end}
  `)
  const row = result.rows[0] as
    | { retained: number | string; total: number | string }
    | undefined
  return percent(Number(row?.retained ?? 0), Number(row?.total ?? 0))
}

async function operationsAnalytics(
  db: Db,
  dayStart: Date,
  dayEnd: Date,
  decimals: Map<string, number>,
  reportingDecimals: number,
) {
  const [gameRows, caseRows, gameUsers, caseUsers, retention] =
    await Promise.all([
      db
        .select({
          amount: sql<string>`coalesce(sum(${schema.gameBet.amount}), 0)::text`,
          currency: schema.gameBet.currency,
          payout: sql<string>`coalesce(sum(${schema.gameBet.payout}), 0)::text`,
        })
        .from(schema.gameBet)
        .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            inArray(schema.gameBet.status, [...SETTLED_BET_STATUSES]),
            gte(schema.gameBet.createdAt, dayStart),
            lt(schema.gameBet.createdAt, dayEnd),
          ),
        )
        .groupBy(schema.gameBet.currency),
      db
        .select({
          amount: sql<string>`coalesce(sum(${schema.caseOpen.amount}), 0)::text`,
          currency: schema.caseOpen.currency,
          payout: sql<string>`coalesce(sum(${schema.caseOpen.payout}), 0)::text`,
        })
        .from(schema.caseOpen)
        .innerJoin(schema.user, eq(schema.user.id, schema.caseOpen.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            eq(schema.caseOpen.status, 'settled'),
            gte(schema.caseOpen.createdAt, dayStart),
            lt(schema.caseOpen.createdAt, dayEnd),
          ),
        )
        .groupBy(schema.caseOpen.currency),
      db
        .selectDistinct({ userId: schema.gameBet.userId })
        .from(schema.gameBet)
        .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            gte(schema.gameBet.createdAt, dayStart),
            lt(schema.gameBet.createdAt, dayEnd),
          ),
        ),
      db
        .selectDistinct({ userId: schema.caseOpen.userId })
        .from(schema.caseOpen)
        .innerJoin(schema.user, eq(schema.user.id, schema.caseOpen.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            eq(schema.caseOpen.status, 'settled'),
            gte(schema.caseOpen.createdAt, dayStart),
            lt(schema.caseOpen.createdAt, dayEnd),
          ),
        ),
      Promise.all([
        retentionRate(db, dayStart, 1),
        retentionRate(db, dayStart, 7),
      ]),
    ])
  const wageredRows = [...gameRows, ...caseRows]
  const betAmount = normalizeRows(wageredRows, decimals, reportingDecimals)
  const payouts = normalizeRows(
    wageredRows.map((row) => ({ amount: row.payout, currency: row.currency })),
    decimals,
    reportingDecimals,
  )
  const bettors = new Set([
    ...gameUsers.map((row) => row.userId),
    ...caseUsers.map((row) => row.userId),
  ]).size
  return {
    arpu: formatAmount(
      bettors ? (betAmount - payouts) / BigInt(bettors) : 0n,
      reportingDecimals,
    ),
    betAmount: formatAmount(betAmount, reportingDecimals),
    bettors,
    nextDayRetention: retention[0],
    sevenDayRetention: retention[1],
  }
}

function addGameRow(
  products: Map<string, GameAggregate>,
  row: GameAmountRow,
  decimals: Map<string, number>,
  reportingDecimals: number,
) {
  const amount = normalizeDecimals(
    BigInt(row.amount),
    decimals.get(row.currency) ?? reportingDecimals,
    reportingDecimals,
  )
  const payout = normalizeDecimals(
    BigInt(row.payout),
    decimals.get(row.currency) ?? reportingDecimals,
    reportingDecimals,
  )
  const existing = products.get(row.gameId)
  if (existing) {
    existing.betAmount += amount
    existing.losses += row.losses
    existing.payout += payout
    existing.players = Math.max(existing.players, row.players)
    existing.wins += row.wins
    return
  }
  products.set(row.gameId, {
    betAmount: amount,
    gameId: row.gameId,
    losses: row.losses,
    name: row.name,
    payout,
    players: row.players,
    wins: row.wins,
  })
}

function addAggregateRows(
  products: Map<string, GameAggregate>,
  input: {
    decimals: Map<string, number>
    gameId: string
    name: string
    reportingDecimals: number
    rows: Omit<GameAmountRow, 'gameId' | 'name'>[]
  },
) {
  let betAmount = 0n
  let payout = 0n
  let players = 0
  let wins = 0
  let losses = 0
  for (const row of input.rows) {
    betAmount += normalizeDecimals(
      BigInt(row.amount),
      input.decimals.get(row.currency) ?? input.reportingDecimals,
      input.reportingDecimals,
    )
    payout += normalizeDecimals(
      BigInt(row.payout),
      input.decimals.get(row.currency) ?? input.reportingDecimals,
      input.reportingDecimals,
    )
    players = Math.max(players, row.players)
    wins += row.wins
    losses += row.losses
  }
  if (betAmount > 0n) {
    products.set(input.gameId, {
      betAmount,
      gameId: input.gameId,
      losses,
      name: input.name,
      payout,
      players,
      wins,
    })
  }
}

function compareGamePerformance(left: GameAggregate, right: GameAggregate) {
  if (left.betAmount === right.betAmount) {
    return left.name.localeCompare(right.name)
  }
  return left.betAmount > right.betAmount ? -1 : 1
}

async function gamesAnalytics(
  db: Db,
  start: Date,
  decimals: Map<string, number>,
  reportingDecimals: number,
) {
  const [gameRows, caseRows] = await Promise.all([
    db
      .select({
        amount: sql<string>`coalesce(sum(${schema.gameBet.amount}), 0)::text`,
        currency: schema.gameBet.currency,
        gameId: schema.game.id,
        losses: sql<number>`count(*) filter (where ${schema.gameBet.payout} <= ${schema.gameBet.amount})::int`,
        name: schema.game.name,
        payout: sql<string>`coalesce(sum(${schema.gameBet.payout}), 0)::text`,
        players: sql<number>`count(distinct ${schema.gameBet.userId})::int`,
        wins: sql<number>`count(*) filter (where ${schema.gameBet.payout} > ${schema.gameBet.amount})::int`,
      })
      .from(schema.gameBet)
      .innerJoin(schema.game, eq(schema.game.id, schema.gameBet.gameId))
      .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
      .where(
        and(
          eq(schema.user.fundMode, 'real'),
          inArray(schema.gameBet.status, [...SETTLED_BET_STATUSES]),
          gte(schema.gameBet.createdAt, start),
        ),
      )
      .groupBy(schema.game.id, schema.game.name, schema.gameBet.currency),
    db
      .select({
        amount: sql<string>`coalesce(sum(${schema.caseOpen.amount}), 0)::text`,
        currency: schema.caseOpen.currency,
        losses: sql<number>`count(*) filter (where ${schema.caseOpen.payout} <= ${schema.caseOpen.amount})::int`,
        payout: sql<string>`coalesce(sum(${schema.caseOpen.payout}), 0)::text`,
        players: sql<number>`count(distinct ${schema.caseOpen.userId})::int`,
        wins: sql<number>`count(*) filter (where ${schema.caseOpen.payout} > ${schema.caseOpen.amount})::int`,
      })
      .from(schema.caseOpen)
      .innerJoin(schema.user, eq(schema.user.id, schema.caseOpen.userId))
      .where(
        and(
          eq(schema.user.fundMode, 'real'),
          eq(schema.caseOpen.status, 'settled'),
          gte(schema.caseOpen.createdAt, start),
        ),
      )
      .groupBy(schema.caseOpen.currency),
  ])
  const products = new Map<string, GameAggregate>()
  for (const row of gameRows) {
    addGameRow(products, row, decimals, reportingDecimals)
  }
  if (caseRows.length > 0) {
    addAggregateRows(products, {
      decimals,
      gameId: 'cases',
      name: 'Cases',
      reportingDecimals,
      rows: caseRows,
    })
  }
  return [...products.values()].toSorted(compareGamePerformance).map((row) => ({
    betAmount: formatAmount(row.betAmount, reportingDecimals),
    gameId: row.gameId,
    ggr: formatAmount(row.betAmount - row.payout, reportingDecimals),
    losses: row.losses,
    name: row.name,
    players: row.players,
    wins: row.wins,
  }))
}

async function usersAnalytics(db: Db, today: Date, tomorrow: Date) {
  const trendStart = addDays(today, -29)
  const [newUsers, trendRows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.user)
      .where(
        and(
          eq(schema.user.fundMode, 'real'),
          gte(schema.user.createdAt, today),
          lt(schema.user.createdAt, tomorrow),
        ),
      ),
    db.execute(sql`
      select to_char(activity.created_at::date, 'YYYY-MM-DD') as date,
        count(distinct activity.user_id)::int as users
      from (
        select b.created_at, b.user_id
        from ${schema.gameBet} b
        inner join ${schema.user} u on u.id = b.user_id
        where u.fund_mode = 'real' and b.created_at >= ${trendStart}
        union all
        select o.created_at, o.user_id
        from ${schema.caseOpen} o
        inner join ${schema.user} u on u.id = o.user_id
        where u.fund_mode = 'real' and o.created_at >= ${trendStart}
      ) activity
      group by activity.created_at::date
      order by activity.created_at::date
    `),
  ])
  const counts = new Map(
    trendRows.rows.map((row) => {
      const record = row as { date: string; users: number | string }
      return [record.date, Number(record.users)]
    }),
  )
  const activeTrend = Array.from({ length: 30 }, (_, index) => {
    const date = addDays(trendStart, index)
    const key = dayKey(date)
    return { date: key, users: counts.get(key) ?? 0 }
  })
  return { activeTrend, newUsers: newUsers[0]?.total ?? 0 }
}

async function dashboardAnalytics(db: Db, requestedCurrency?: string) {
  const reporting = await findCurrency(db, requestedCurrency)
  const currencies = await db.query.currency.findMany({
    columns: { code: true, decimals: true },
  })
  const decimals = new Map(currencies.map((row) => [row.code, row.decimals]))
  const today = startOfUtcDay()
  const tomorrow = addDays(today, 1)
  const thirtyDaysAgo = addDays(today, -29)
  const [money, operations, games, users] = await Promise.all([
    moneyAnalytics(db, today, tomorrow, decimals, reporting.decimals),
    operationsAnalytics(db, today, tomorrow, decimals, reporting.decimals),
    gamesAnalytics(db, thirtyDaysAgo, decimals, reporting.decimals),
    usersAnalytics(db, today, tomorrow),
  ])
  return {
    games,
    generatedAt: new Date().toISOString(),
    money,
    operations,
    reportingCurrency: reporting.code,
    users,
  }
}

export function registerAdminAnalyticsRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: (request) =>
      dashboardAnalytics(fastify.db, request.query.currency),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetDashboardAnalytics',
      querystring: AdminDashboardAnalyticsQuery,
      response: { 200: AdminDashboardAnalytics, ...failures },
    },
    url: `${PREFIX}/analytics`,
  })
}
