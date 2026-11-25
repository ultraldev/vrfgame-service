import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { currency as findCurrency } from '@/lib/currency'
import { domainError } from '@/lib/domain-errors'
import { formatAmount } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'
import {
  ACQUISITION_TIMEZONES,
  isWindowImmature,
  listLocalDays,
  localDayEndUtc,
  ratePercent,
} from '@/modules/acquisition/util'

const PREFIX = `${API_PREFIX}/admin/acquisition`
const failures = resourceFailures
const HOURS_PER_DAY = 24
const COHORT_CACHE_TTL_SECONDS = 300

export const AcquisitionCohortQuery = z
  .object({
    channelId: z.string().trim().min(1).max(64).optional(),
    currency: z.string().trim().min(1).max(16).optional(),
    from: z.iso.date(),
    timezone: z.enum(['GMT+8', 'GMT+0', 'GMT-8']),
    to: z.iso.date(),
  })
  .refine((query) => query.from <= query.to, {
    message: 'Report start date must not be after the end date',
    path: ['from'],
  })
  .refine(
    (query) =>
      Date.parse(`${query.to}T00:00:00.000Z`) -
        Date.parse(`${query.from}T00:00:00.000Z`) <=
      30 * 86_400_000,
    {
      message: 'Date range cannot exceed 31 days',
      path: ['to'],
    },
  )

const AcquisitionCohortD0 = z.object({
  avgFirstDeposit: z.string(),
  betAmount: z.string(),
  bettors: z.number().int().nonnegative(),
  depositAmount: z.string(),
  depositCount: z.number().int().nonnegative(),
  firstDepositAmount: z.string(),
  firstDepositRate: z.number().nonnegative(),
  ftdBetRate: z.number().nonnegative(),
  ftdCount: z.number().int().nonnegative(),
  netDeposits: z.string(),
  reloadCount: z.number().int().nonnegative(),
  reloadRate: z.number().nonnegative(),
})

const AcquisitionCohortWindowReady = z.object({
  betRetention: z.number().nonnegative(),
  depositAmount: z.string(),
  firstDepositRate: z.number().nonnegative(),
  ftdCount: z.number().int().nonnegative(),
  immature: z.literal(false),
  netDeposits: z.string(),
  reloadRate: z.number().nonnegative(),
})

const AcquisitionCohortWindowImmature = z.object({
  immature: z.literal(true),
})

const AcquisitionCohortWindow = z.discriminatedUnion('immature', [
  AcquisitionCohortWindowReady,
  AcquisitionCohortWindowImmature,
])

export const AcquisitionCohortReport = z.object({
  channelId: z.string().nullable(),
  days: z.array(
    z.object({
      d0: AcquisitionCohortD0,
      d3: AcquisitionCohortWindow,
      d7: AcquisitionCohortWindow,
      date: z.iso.date(),
      registered: z.number().int().nonnegative(),
    }),
  ),
  decimals: z.number().int().nonnegative(),
  from: z.iso.date(),
  generatedAt: z.iso.datetime(),
  reportingCurrency: z.string(),
  timezone: z.string(),
  to: z.iso.date(),
})

z.globalRegistry.add(AcquisitionCohortReport, {
  id: 'AcquisitionCohortReport',
})
z.globalRegistry.add(AcquisitionCohortD0, {
  id: 'AcquisitionCohortD0',
})
z.globalRegistry.add(AcquisitionCohortWindow, {
  id: 'AcquisitionCohortWindow',
})

interface CohortRow {
  d0_bet_amount: string
  d0_bet_users: number | string
  d0_deposit_amount: string
  d0_deposit_count: number | string
  d0_ftd_amount: string
  d0_ftd_bet_users: number | string
  d0_ftd_count: number | string
  d0_reload_count: number | string
  d0_withdraw_amount: string
  d3_bet_users: number | string
  d3_deposit_amount: string
  d3_ftd_count: number | string
  d3_reload_count: number | string
  d3_withdraw_amount: string
  d7_bet_users: number | string
  d7_deposit_amount: string
  d7_ftd_count: number | string
  d7_reload_count: number | string
  d7_withdraw_amount: string
  reg_day: string
  registered: number | string
}

function toInt(value: string | number | undefined) {
  return Number(value ?? 0)
}

function windowMetrics(input: {
  bettors: number
  decimals: number
  deposits: bigint
  ftd: number
  registered: number
  reloads: number
  withdrawals: bigint
}) {
  return {
    betRetention: ratePercent(input.bettors, input.registered),
    depositAmount: formatAmount(input.deposits, input.decimals),
    firstDepositRate: ratePercent(input.ftd, input.registered),
    ftdCount: input.ftd,
    immature: false as const,
    netDeposits: formatAmount(
      input.deposits - input.withdrawals,
      input.decimals,
    ),
    reloadRate: ratePercent(input.reloads, input.ftd),
  }
}

async function queryCohortRows(
  db: Db,
  query: z.infer<typeof AcquisitionCohortQuery>,
  offsetHours: number,
  reportingDecimals: number,
  maxAt: Date,
) {
  const channelFilter = query.channelId
    ? sql`and ua.channel_id = ${query.channelId}`
    : sql``
  const result = await db.execute(sql`
    with cohort as (
      select
        u.id,
        u.created_at,
        ((u.created_at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date as reg_day
      from ${schema.user} u
      left join ${schema.userAttribution} ua on ua.user_id = u.id
      where u.fund_mode = 'real'
        and ((u.created_at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date
          between ${query.from}::date and ${query.to}::date
        ${channelFilter}
    ),
    cash as (
      select
        d.user_id,
        d.created_at as at,
        (coalesce(d.actual_amount, d.expected_amount)::numeric * power(10::numeric, ${reportingDecimals} - cur.decimals)) as amt
      from ${schema.cryptoDeposit} d
      join ${schema.currency} cur on cur.code = d.currency_code
      join cohort c on c.id = d.user_id
        and d.created_at >= c.created_at
        and d.created_at < ${maxAt}
      where d.status = 'succeeded'
      union all
      select
        o.user_id,
        o.created_at as at,
        (o.amount::numeric * power(10::numeric, ${reportingDecimals} - cur.decimals)) as amt
      from ${schema.fiatOrder} o
      join ${schema.currency} cur on cur.code = o.currency_code
      join cohort c on c.id = o.user_id
        and o.created_at >= c.created_at
        and o.created_at < ${maxAt}
      where o.type = 'deposit'
        and o.status = 'succeeded'
    ),
    ftd as (
      select distinct on (user_id) user_id, at as ftd_at, amt as ftd_amt
      from cash
      order by user_id, at
    ),
    withdrawals as (
      select
        w.user_id,
        w.created_at as at,
        (w.amount::numeric * power(10::numeric, ${reportingDecimals} - cur.decimals)) as amt
      from ${schema.cryptoWithdrawal} w
      join ${schema.currency} cur on cur.code = w.currency_code
      join cohort c on c.id = w.user_id
        and w.created_at >= c.created_at
        and w.created_at < ${maxAt}
      where w.status = 'succeeded'
      union all
      select
        o.user_id,
        o.created_at as at,
        (o.amount::numeric * power(10::numeric, ${reportingDecimals} - cur.decimals)) as amt
      from ${schema.fiatOrder} o
      join ${schema.currency} cur on cur.code = o.currency_code
      join cohort c on c.id = o.user_id
        and o.created_at >= c.created_at
        and o.created_at < ${maxAt}
      where o.type = 'payout'
        and o.status = 'succeeded'
    ),
    bets as (
      select
        b.user_id,
        b.created_at as at,
        (b.amount::numeric * power(10::numeric, ${reportingDecimals} - cur.decimals)) as amt
      from ${schema.gameBet} b
      join ${schema.currency} cur on cur.code = b.currency
      join cohort c on c.id = b.user_id
        and b.created_at >= c.created_at
        and b.created_at < ${maxAt}
      where b.status in ('settled', 'cashed_out', 'lost')
      union all
      select
        o.user_id,
        o.created_at as at,
        (o.amount::numeric * power(10::numeric, ${reportingDecimals} - cur.decimals)) as amt
      from ${schema.caseOpen} o
      join ${schema.currency} cur on cur.code = o.currency
      join cohort c on c.id = o.user_id
        and o.created_at >= c.created_at
        and o.created_at < ${maxAt}
      where o.status = 'settled'
    ),
    facts as (
      select
        c.reg_day,
        exists (
          select 1 from ftd f
          where f.user_id = c.id
            and ((f.ftd_at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ) as d0_ftd,
        coalesce((
          select f.ftd_amt from ftd f
          where f.user_id = c.id
            and ((f.ftd_at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ), 0) as d0_ftd_amt,
        coalesce((
          select sum(x.amt) from cash x
          where x.user_id = c.id
            and ((x.at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ), 0) as d0_dep,
        coalesce((
          select count(*) from cash x
          where x.user_id = c.id
            and ((x.at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ), 0) as d0_dep_n,
        (
          (select count(*) from cash x
           where x.user_id = c.id
             and ((x.at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day) >= 2
        ) as d0_reload,
        exists (
          select 1 from bets b
          where b.user_id = c.id
            and ((b.at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ) as d0_bet,
        exists (
          select 1 from ftd f
          join bets b on b.user_id = c.id
          where f.user_id = c.id
            and ((f.ftd_at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
            and b.at >= f.ftd_at
            and ((b.at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ) as d0_ftd_bet,
        coalesce((
          select sum(b.amt) from bets b
          where b.user_id = c.id
            and ((b.at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ), 0) as d0_bet_amt,
        coalesce((
          select sum(w.amt) from withdrawals w
          where w.user_id = c.id
            and ((w.at at time zone 'UTC') + make_interval(hours => ${offsetHours}))::date = c.reg_day
        ), 0) as d0_wd,
        exists (
          select 1 from ftd f
          where f.user_id = c.id
            and f.ftd_at >= c.created_at
            and f.ftd_at < c.created_at + interval '72 hours'
        ) as d3_ftd,
        exists (
          select 1 from ftd f
          join cash x on x.user_id = c.id and x.at > f.ftd_at
          where f.user_id = c.id
            and f.ftd_at >= c.created_at
            and f.ftd_at < c.created_at + interval '72 hours'
            and x.at < c.created_at + interval '72 hours'
        ) as d3_reload,
        exists (
          select 1 from bets b
          where b.user_id = c.id
            and b.at >= c.created_at
            and b.at < c.created_at + interval '72 hours'
        ) as d3_bet,
        coalesce((
          select sum(x.amt) from cash x
          where x.user_id = c.id
            and x.at >= c.created_at
            and x.at < c.created_at + interval '72 hours'
        ), 0) as d3_dep,
        coalesce((
          select sum(w.amt) from withdrawals w
          where w.user_id = c.id
            and w.at >= c.created_at
            and w.at < c.created_at + interval '72 hours'
        ), 0) as d3_wd,
        exists (
          select 1 from ftd f
          where f.user_id = c.id
            and f.ftd_at >= c.created_at
            and f.ftd_at < c.created_at + interval '168 hours'
        ) as d7_ftd,
        exists (
          select 1 from ftd f
          join cash x on x.user_id = c.id and x.at > f.ftd_at
          where f.user_id = c.id
            and f.ftd_at >= c.created_at
            and f.ftd_at < c.created_at + interval '168 hours'
            and x.at < c.created_at + interval '168 hours'
        ) as d7_reload,
        exists (
          select 1 from bets b
          where b.user_id = c.id
            and b.at >= c.created_at
            and b.at < c.created_at + interval '168 hours'
        ) as d7_bet,
        coalesce((
          select sum(x.amt) from cash x
          where x.user_id = c.id
            and x.at >= c.created_at
            and x.at < c.created_at + interval '168 hours'
        ), 0) as d7_dep,
        coalesce((
          select sum(w.amt) from withdrawals w
          where w.user_id = c.id
            and w.at >= c.created_at
            and w.at < c.created_at + interval '168 hours'
        ), 0) as d7_wd
      from cohort c
    )
    select
      f.reg_day::text as reg_day,
      count(*)::int as registered,
      count(*) filter (where f.d0_ftd)::int as d0_ftd_count,
      coalesce(sum(f.d0_ftd_amt) filter (where f.d0_ftd), 0)::bigint::text as d0_ftd_amount,
      coalesce(sum(f.d0_dep), 0)::bigint::text as d0_deposit_amount,
      coalesce(sum(f.d0_dep_n), 0)::int as d0_deposit_count,
      count(*) filter (where f.d0_reload)::int as d0_reload_count,
      count(*) filter (where f.d0_bet)::int as d0_bet_users,
      count(*) filter (where f.d0_ftd_bet)::int as d0_ftd_bet_users,
      coalesce(sum(f.d0_bet_amt), 0)::bigint::text as d0_bet_amount,
      coalesce(sum(f.d0_wd), 0)::bigint::text as d0_withdraw_amount,
      count(*) filter (where f.d3_ftd)::int as d3_ftd_count,
      count(*) filter (where f.d3_reload)::int as d3_reload_count,
      count(*) filter (where f.d3_bet)::int as d3_bet_users,
      coalesce(sum(f.d3_dep), 0)::bigint::text as d3_deposit_amount,
      coalesce(sum(f.d3_wd), 0)::bigint::text as d3_withdraw_amount,
      count(*) filter (where f.d7_ftd)::int as d7_ftd_count,
      count(*) filter (where f.d7_reload)::int as d7_reload_count,
      count(*) filter (where f.d7_bet)::int as d7_bet_users,
      coalesce(sum(f.d7_dep), 0)::bigint::text as d7_deposit_amount,
      coalesce(sum(f.d7_wd), 0)::bigint::text as d7_withdraw_amount
    from facts f
    group by f.reg_day
  `)
  return result.rows as unknown as CohortRow[]
}

function d0Metrics(
  row: CohortRow | undefined,
  registered: number,
  decimals: number,
) {
  const ftd = toInt(row?.d0_ftd_count)
  const ftdAmount = BigInt(row?.d0_ftd_amount ?? '0')
  const deposits = BigInt(row?.d0_deposit_amount ?? '0')
  const withdrawals = BigInt(row?.d0_withdraw_amount ?? '0')
  return {
    avgFirstDeposit: formatAmount(ftd ? ftdAmount / BigInt(ftd) : 0n, decimals),
    betAmount: formatAmount(BigInt(row?.d0_bet_amount ?? '0'), decimals),
    bettors: toInt(row?.d0_bet_users),
    depositAmount: formatAmount(deposits, decimals),
    depositCount: toInt(row?.d0_deposit_count),
    firstDepositAmount: formatAmount(ftdAmount, decimals),
    firstDepositRate: ratePercent(ftd, registered),
    ftdBetRate: ratePercent(toInt(row?.d0_ftd_bet_users), ftd),
    ftdCount: ftd,
    netDeposits: formatAmount(deposits - withdrawals, decimals),
    reloadCount: toInt(row?.d0_reload_count),
    reloadRate: ratePercent(toInt(row?.d0_reload_count), ftd),
  }
}

function cohortDayMetrics(input: {
  day: string
  decimals: number
  now: Date
  offsetHours: number
  row: CohortRow | undefined
}) {
  const registered = toInt(input.row?.registered)
  const d3Immature = isWindowImmature(
    input.day,
    input.offsetHours,
    HOURS_PER_DAY * 3,
    input.now,
  )
  const d7Immature = isWindowImmature(
    input.day,
    input.offsetHours,
    HOURS_PER_DAY * 7,
    input.now,
  )
  return {
    d0: d0Metrics(input.row, registered, input.decimals),
    d3: d3Immature
      ? { immature: true as const }
      : windowMetrics({
          bettors: toInt(input.row?.d3_bet_users),
          decimals: input.decimals,
          deposits: BigInt(input.row?.d3_deposit_amount ?? '0'),
          ftd: toInt(input.row?.d3_ftd_count),
          registered,
          reloads: toInt(input.row?.d3_reload_count),
          withdrawals: BigInt(input.row?.d3_withdraw_amount ?? '0'),
        }),
    d7: d7Immature
      ? { immature: true as const }
      : windowMetrics({
          bettors: toInt(input.row?.d7_bet_users),
          decimals: input.decimals,
          deposits: BigInt(input.row?.d7_deposit_amount ?? '0'),
          ftd: toInt(input.row?.d7_ftd_count),
          registered,
          reloads: toInt(input.row?.d7_reload_count),
          withdrawals: BigInt(input.row?.d7_withdraw_amount ?? '0'),
        }),
    date: input.day,
    registered,
  }
}

async function acquisitionCohortReport(
  db: Db,
  query: z.infer<typeof AcquisitionCohortQuery>,
) {
  const channelId = query.channelId
  if (channelId) {
    const channel = await db.query.acquisitionChannel.findFirst({
      columns: { id: true },
      where: (table, { eq }) => eq(table.id, channelId),
    })
    if (!channel) {
      throw domainError(404, 'Acquisition channel not found')
    }
  }
  const reporting = await findCurrency(db, query.currency)
  const offsetHours = ACQUISITION_TIMEZONES[query.timezone]
  const maxAt = new Date(
    localDayEndUtc(query.to, offsetHours).getTime() + 168 * 3_600_000,
  )
  const rows = await queryCohortRows(
    db,
    query,
    offsetHours,
    reporting.decimals,
    maxAt,
  )
  const byDay = new Map(rows.map((row) => [row.reg_day, row]))
  const now = new Date()
  const days = listLocalDays(query.from, query.to).map((day) =>
    cohortDayMetrics({
      day,
      decimals: reporting.decimals,
      now,
      offsetHours,
      row: byDay.get(day),
    }),
  )
  return {
    channelId: query.channelId ?? null,
    days,
    decimals: reporting.decimals,
    from: query.from,
    generatedAt: now.toISOString(),
    reportingCurrency: reporting.code,
    timezone: query.timezone,
    to: query.to,
  }
}

export function registerAdminAcquisitionCohortRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: async (request) => {
      const cacheKey = [
        'admin:acquisition:cohort',
        request.query.timezone,
        request.query.from,
        request.query.to,
        request.query.channelId ?? '_',
        request.query.currency ?? '_',
      ].join(':')
      const cached = await fastify.redis.get(cacheKey)
      if (cached) {
        try {
          return AcquisitionCohortReport.parse(JSON.parse(cached))
        } catch {
          await fastify.redis.del(cacheKey)
        }
      }
      const report = await acquisitionCohortReport(fastify.db, request.query)
      await fastify.redis.set(
        cacheKey,
        JSON.stringify(report),
        'EX',
        COHORT_CACHE_TTL_SECONDS,
      )
      return report
    },
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetAcquisitionCohorts',
      querystring: AcquisitionCohortQuery,
      response: { 200: AcquisitionCohortReport, ...failures },
    },
    url: `${PREFIX}/reports/cohorts`,
  })
}
