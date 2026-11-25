import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { and, eq, gte, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { currency as findCurrency } from '@/lib/currency'
import { formatAmount } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'

const PREFIX = `${API_PREFIX}/admin/dashboard`
const failures = resourceFailures
const SETTLED_BET_STATUSES = ['settled', 'cashed_out', 'lost'] as const

export const AdminDashboardQuery = z.object({
  currency: z.string().trim().min(1).max(16).optional(),
})

export const AdminDashboard = z.object({
  generatedAt: z.iso.datetime(),
  reportingCurrency: z.string(),
  revenueByCurrency: z.object({
    items: z.array(
      z.object({
        currency: z.string(),
        decimals: z.number().int(),
        revenue: z.string(),
        wagered: z.string(),
      }),
    ),
  }),
  revenueTrend: z.object({
    from: z.iso.date(),
    items: z.array(
      z.object({
        date: z.iso.date(),
        revenue: z.string(),
      }),
    ),
    to: z.iso.date(),
  }),
  stats: z.object({
    activeBets: z.number().int().nonnegative(),
    activeGames: z.number().int().nonnegative(),
    activeUsersToday: z.number().int().nonnegative(),
    pendingRiskEvents: z.number().int().nonnegative(),
    todayRevenue: z.string(),
    totalUsers: z.number().int().nonnegative(),
  }),
})

z.globalRegistry.add(AdminDashboard, { id: 'AdminDashboard' })

interface RevenueRow {
  currency: string
  revenue: bigint
  wagered: bigint
}

function startOfUtcDay(date = new Date()) {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  )
}

function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 86_400_000)
}

function dayKey(date: Date) {
  return date.toISOString().slice(0, 10)
}

async function revenueRows(
  db: Db,
  from: Date,
  currencyCode?: string,
): Promise<RevenueRow[]> {
  const currencyFilter =
    currencyCode === undefined
      ? undefined
      : eq(schema.gameBet.currency, currencyCode)
  const caseCurrencyFilter =
    currencyCode === undefined
      ? undefined
      : eq(schema.caseOpen.currency, currencyCode)
  const raffleCurrencyFilter =
    currencyCode === undefined
      ? undefined
      : eq(schema.raffleEntry.currency, currencyCode)

  const [games, cases, battles, raffleIncome, rafflePayouts] =
    await Promise.all([
      db
        .select({
          currency: schema.gameBet.currency,
          revenue: sql<string>`coalesce(sum(${schema.gameBet.amount} - ${schema.gameBet.payout}), 0)::text`,
          wagered: sql<string>`coalesce(sum(${schema.gameBet.amount}), 0)::text`,
        })
        .from(schema.gameBet)
        .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            inArray(schema.gameBet.status, [...SETTLED_BET_STATUSES]),
            gte(schema.gameBet.createdAt, from),
            currencyFilter,
          ),
        )
        .groupBy(schema.gameBet.currency),
      db
        .select({
          currency: schema.caseOpen.currency,
          revenue: sql<string>`coalesce(sum(${schema.caseOpen.amount} - ${schema.caseOpen.payout}), 0)::text`,
          wagered: sql<string>`coalesce(sum(${schema.caseOpen.amount}), 0)::text`,
        })
        .from(schema.caseOpen)
        .innerJoin(schema.user, eq(schema.user.id, schema.caseOpen.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            eq(schema.caseOpen.status, 'settled'),
            gte(schema.caseOpen.createdAt, from),
            caseCurrencyFilter,
          ),
        )
        .groupBy(schema.caseOpen.currency),
      db
        .select({
          currency: schema.caseBattle.currency,
          revenue: sql<string>`coalesce(sum(${schema.caseBattle.totalPot} - coalesce(player_payouts.payout, 0)), 0)::text`,
          wagered: sql<string>`coalesce(sum(${schema.caseBattle.totalPot}), 0)::text`,
        })
        .from(schema.caseBattle)
        .leftJoin(
          sql`(
            select battle_id, sum(payout) as payout
            from ${schema.caseBattlePlayer}
            group by battle_id
          ) as player_payouts`,
          sql`player_payouts.battle_id = ${schema.caseBattle.id}`,
        )
        .where(
          and(
            eq(schema.caseBattle.status, 'settled'),
            gte(schema.caseBattle.createdAt, from),
            currencyCode === undefined
              ? undefined
              : eq(schema.caseBattle.currency, currencyCode),
          ),
        )
        .groupBy(schema.caseBattle.currency),
      db
        .select({
          currency: schema.raffleEntry.currency,
          revenue: sql<string>`coalesce(sum(${schema.raffleEntry.amount}), 0)::text`,
          wagered: sql<string>`coalesce(sum(${schema.raffleEntry.amount}), 0)::text`,
        })
        .from(schema.raffleEntry)
        .innerJoin(
          schema.raffleRound,
          eq(schema.raffleRound.id, schema.raffleEntry.roundId),
        )
        .where(
          and(
            eq(schema.raffleRound.status, 'settled'),
            gte(schema.raffleEntry.createdAt, from),
            raffleCurrencyFilter,
          ),
        )
        .groupBy(schema.raffleEntry.currency),
      db
        .select({
          currency: schema.raffleRound.payoutCurrency,
          revenue: sql<string>`coalesce(sum(${schema.raffleRound.payoutAmount}), 0)::text`,
        })
        .from(schema.raffleRound)
        .where(
          and(
            eq(schema.raffleRound.status, 'settled'),
            gte(schema.raffleRound.settledAt, from),
            currencyCode === undefined
              ? undefined
              : eq(schema.raffleRound.payoutCurrency, currencyCode),
          ),
        )
        .groupBy(schema.raffleRound.payoutCurrency),
    ])

  const totals = new Map<string, RevenueRow>()
  function add(currency: string, wagered: bigint, revenue: bigint) {
    const current = totals.get(currency) ?? {
      currency,
      revenue: 0n,
      wagered: 0n,
    }
    current.revenue += revenue
    current.wagered += wagered
    totals.set(currency, current)
  }
  for (const row of [...games, ...cases, ...battles]) {
    add(row.currency, BigInt(row.wagered), BigInt(row.revenue))
  }
  for (const row of raffleIncome) {
    add(row.currency, BigInt(row.wagered), BigInt(row.revenue))
  }
  for (const row of rafflePayouts) {
    add(row.currency, 0n, -BigInt(row.revenue))
  }
  return [...totals.values()]
}

async function dailyRevenueTrend(db: Db, from: Date, currencyCode: string) {
  const [games, cases, battles, raffleIncome, rafflePayouts] =
    await Promise.all([
      db
        .select({
          day: sql<string>`to_char(date_trunc('day', ${schema.gameBet.createdAt}), 'YYYY-MM-DD')`,
          revenue: sql<string>`coalesce(sum(${schema.gameBet.amount} - ${schema.gameBet.payout}), 0)::text`,
        })
        .from(schema.gameBet)
        .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            eq(schema.gameBet.currency, currencyCode),
            inArray(schema.gameBet.status, [...SETTLED_BET_STATUSES]),
            gte(schema.gameBet.createdAt, from),
          ),
        )
        .groupBy(sql`date_trunc('day', ${schema.gameBet.createdAt})`),
      db
        .select({
          day: sql<string>`to_char(date_trunc('day', ${schema.caseOpen.createdAt}), 'YYYY-MM-DD')`,
          revenue: sql<string>`coalesce(sum(${schema.caseOpen.amount} - ${schema.caseOpen.payout}), 0)::text`,
        })
        .from(schema.caseOpen)
        .innerJoin(schema.user, eq(schema.user.id, schema.caseOpen.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            eq(schema.caseOpen.currency, currencyCode),
            eq(schema.caseOpen.status, 'settled'),
            gte(schema.caseOpen.createdAt, from),
          ),
        )
        .groupBy(sql`date_trunc('day', ${schema.caseOpen.createdAt})`),
      db
        .select({
          day: sql<string>`to_char(date_trunc('day', ${schema.caseBattle.createdAt}), 'YYYY-MM-DD')`,
          revenue: sql<string>`coalesce(sum(${schema.caseBattle.totalPot} - coalesce(player_payouts.payout, 0)), 0)::text`,
        })
        .from(schema.caseBattle)
        .leftJoin(
          sql`(
            select battle_id, sum(payout) as payout
            from ${schema.caseBattlePlayer}
            group by battle_id
          ) as player_payouts`,
          sql`player_payouts.battle_id = ${schema.caseBattle.id}`,
        )
        .where(
          and(
            eq(schema.caseBattle.currency, currencyCode),
            eq(schema.caseBattle.status, 'settled'),
            gte(schema.caseBattle.createdAt, from),
          ),
        )
        .groupBy(sql`date_trunc('day', ${schema.caseBattle.createdAt})`),
      db
        .select({
          day: sql<string>`to_char(date_trunc('day', ${schema.raffleEntry.createdAt}), 'YYYY-MM-DD')`,
          revenue: sql<string>`coalesce(sum(${schema.raffleEntry.amount}), 0)::text`,
        })
        .from(schema.raffleEntry)
        .innerJoin(
          schema.raffleRound,
          eq(schema.raffleRound.id, schema.raffleEntry.roundId),
        )
        .where(
          and(
            eq(schema.raffleEntry.currency, currencyCode),
            eq(schema.raffleRound.status, 'settled'),
            gte(schema.raffleEntry.createdAt, from),
          ),
        )
        .groupBy(sql`date_trunc('day', ${schema.raffleEntry.createdAt})`),
      db
        .select({
          day: sql<string>`to_char(date_trunc('day', ${schema.raffleRound.settledAt}), 'YYYY-MM-DD')`,
          revenue: sql<string>`coalesce(sum(${schema.raffleRound.payoutAmount}), 0)::text`,
        })
        .from(schema.raffleRound)
        .where(
          and(
            eq(schema.raffleRound.payoutCurrency, currencyCode),
            eq(schema.raffleRound.status, 'settled'),
            gte(schema.raffleRound.settledAt, from),
          ),
        )
        .groupBy(sql`date_trunc('day', ${schema.raffleRound.settledAt})`),
    ])
  const byDay = new Map<string, bigint>()
  for (const row of [...games, ...cases, ...battles, ...raffleIncome]) {
    byDay.set(row.day, (byDay.get(row.day) ?? 0n) + BigInt(row.revenue))
  }
  for (const row of rafflePayouts) {
    byDay.set(row.day, (byDay.get(row.day) ?? 0n) - BigInt(row.revenue))
  }
  return byDay
}

async function dashboard(db: Db, requestedCurrency?: string) {
  const reporting = await findCurrency(db, requestedCurrency)
  const today = startOfUtcDay()
  const trendStart = addDays(today, -29)
  const currencies = await db.query.currency.findMany({
    columns: { code: true, decimals: true },
    orderBy: (table, { asc }) => [asc(table.code)],
  })
  const decimals = new Map(currencies.map((row) => [row.code, row.decimals]))
  const [totalUsers, activeGames, pendingRiskEvents, activeBets, activeUsers] =
    await Promise.all([
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(schema.user)
        .where(eq(schema.user.fundMode, 'real')),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(schema.game)
        .where(eq(schema.game.status, 'active')),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(schema.riskEvent)
        .where(inArray(schema.riskEvent.status, ['open', 'reviewing'])),
      db
        .select({
          total: sql<number>`count(distinct ${schema.gameBet.userId})::int`,
        })
        .from(schema.gameBet)
        .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
        .where(
          and(
            eq(schema.gameBet.status, 'active'),
            eq(schema.user.fundMode, 'real'),
          ),
        ),
      db
        .select({
          total: sql<number>`count(distinct ${schema.gameBet.userId})::int`,
        })
        .from(schema.gameBet)
        .innerJoin(schema.user, eq(schema.user.id, schema.gameBet.userId))
        .where(
          and(
            eq(schema.user.fundMode, 'real'),
            gte(schema.gameBet.createdAt, today),
          ),
        ),
    ])
  const [dailyRevenue, byCurrencyRows] = await Promise.all([
    dailyRevenueTrend(db, trendStart, reporting.code),
    revenueRows(db, trendStart),
  ])
  const trend = Array.from({ length: 30 }, (_, index) => {
    const date = dayKey(addDays(trendStart, index))
    return {
      date,
      revenue: formatAmount(dailyRevenue.get(date) ?? 0n, reporting.decimals),
    }
  })
  const todayRevenue = dailyRevenue.get(dayKey(today)) ?? 0n

  return {
    generatedAt: new Date().toISOString(),
    reportingCurrency: reporting.code,
    revenueByCurrency: {
      items: byCurrencyRows
        .filter((row) => decimals.has(row.currency))
        .map((row) => ({
          currency: row.currency,
          decimals: decimals.get(row.currency) ?? 0,
          revenue: formatAmount(row.revenue, decimals.get(row.currency) ?? 0),
          wagered: formatAmount(row.wagered, decimals.get(row.currency) ?? 0),
        })),
    },
    revenueTrend: {
      from: trendStart.toISOString().slice(0, 10),
      items: trend,
      to: today.toISOString().slice(0, 10),
    },
    stats: {
      activeBets: activeBets[0]?.total ?? 0,
      activeGames: activeGames[0]?.total ?? 0,
      activeUsersToday: activeUsers[0]?.total ?? 0,
      pendingRiskEvents: pendingRiskEvents[0]?.total ?? 0,
      todayRevenue: formatAmount(todayRevenue, reporting.decimals),
      totalUsers: totalUsers[0]?.total ?? 0,
    },
  }
}

export function registerAdminDashboardRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: (request) => dashboard(fastify.db, request.query.currency),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetDashboard',
      querystring: AdminDashboardQuery,
      response: { 200: AdminDashboard, ...failures },
    },
    url: PREFIX,
  })
}
