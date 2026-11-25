import { randomUUID } from 'node:crypto'

import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { asc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { currency as findCurrency } from '@/lib/currency'
import { domainError } from '@/lib/domain-errors'
import { formatAmount } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'

const PREFIX = `${API_PREFIX}/admin/acquisition`
const failures = resourceFailures

export const AdminAcquisitionChannel = z.object({
  createdAt: z.iso.datetime(),
  enabled: z.boolean(),
  id: z.string(),
  name: z.string(),
  updatedAt: z.iso.datetime(),
})

export const AdminAcquisitionChannelList = z.object({
  items: z.array(AdminAcquisitionChannel),
})

export const AdminAcquisitionChannelParams = z.object({
  channelId: z.string().trim().min(1).max(64),
})

export const AdminCreateAcquisitionChannel = z.object({
  enabled: z.boolean().default(true),
  name: z.string().trim().min(1).max(80),
})

export const AdminUpdateAcquisitionChannel = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1).max(80).optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminAcquisitionReportQuery = z.object({
  channelId: z.string().trim().min(1).max(64).optional(),
  currency: z.string().trim().min(1).max(16).optional(),
  from: z.iso.date(),
  to: z.iso.date(),
})

export const AdminAcquisitionReportDay = z.object({
  attributed: z.number().int().nonnegative(),
  betAmount: z.string(),
  bettors: z.number().int().nonnegative(),
  date: z.iso.date(),
  depositAmount: z.string(),
  depositors: z.number().int().nonnegative(),
  registered: z.number().int().nonnegative(),
})

export const AdminAcquisitionReport = z.object({
  channelId: z.string().nullable(),
  currency: z.string(),
  days: z.array(AdminAcquisitionReportDay),
  from: z.iso.date(),
  generatedAt: z.iso.datetime(),
  to: z.iso.date(),
})

z.globalRegistry.add(AdminAcquisitionChannel, {
  id: 'AdminAcquisitionChannel',
})
z.globalRegistry.add(AdminAcquisitionChannelList, {
  id: 'AdminAcquisitionChannelList',
})
z.globalRegistry.add(AdminAcquisitionReportDay, {
  id: 'AdminAcquisitionReportDay',
})
z.globalRegistry.add(AdminAcquisitionReport, {
  id: 'AdminAcquisitionReport',
})

function channelRecord(row: typeof schema.acquisitionChannel.$inferSelect) {
  return {
    createdAt: row.createdAt.toISOString(),
    enabled: row.enabled,
    id: row.id,
    name: row.name,
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function listChannels(db: Db) {
  const rows = await db.query.acquisitionChannel.findMany({
    orderBy: [asc(schema.acquisitionChannel.createdAt)],
  })
  return { items: rows.map(channelRecord) }
}

async function createChannel(
  db: Db,
  input: z.infer<typeof AdminCreateAcquisitionChannel>,
) {
  const [created] = await db
    .insert(schema.acquisitionChannel)
    .values({
      enabled: input.enabled,
      id: randomUUID(),
      name: input.name,
    })
    .returning()
  if (!created) {
    throw new Error('Failed to create acquisition channel')
  }
  return channelRecord(created)
}

async function updateChannel(
  db: Db,
  channelId: string,
  input: z.infer<typeof AdminUpdateAcquisitionChannel>,
) {
  const [updated] = await db
    .update(schema.acquisitionChannel)
    .set({
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.name === undefined ? {} : { name: input.name }),
      updatedAt: new Date(),
    })
    .where(eq(schema.acquisitionChannel.id, channelId))
    .returning()
  if (!updated) {
    throw domainError(404, 'Acquisition channel not found')
  }
  return channelRecord(updated)
}

function parseUtcDay(value: string) {
  return new Date(`${value}T00:00:00.000Z`)
}

function nextUtcDay(value: string) {
  return new Date(parseUtcDay(value).getTime() + 86_400_000)
}

async function acquisitionReport(
  db: Db,
  query: z.infer<typeof AdminAcquisitionReportQuery>,
) {
  const active = await findCurrency(db, query.currency)
  const from = parseUtcDay(query.from)
  const toExclusive = nextUtcDay(query.to)
  if (from >= toExclusive) {
    throw domainError(400, 'Invalid report range')
  }
  if (toExclusive.getTime() - from.getTime() > 31 * 86_400_000) {
    throw domainError(400, 'Date range cannot exceed 31 days')
  }
  const channelFilter = query.channelId
    ? sql`and a.channel_id = ${query.channelId}`
    : sql``

  const [signupRows, betRows] = await Promise.all([
    db.execute(sql`
      with deposits as (
        select
          user_id,
          min(created_at) as first_deposit_at,
          sum(amount) as amount
        from (
          select user_id, created_at, actual_amount as amount
          from ${schema.cryptoDeposit}
          where status = 'succeeded'
            and currency_code = ${active.code}
            and actual_amount is not null
          union all
          select user_id, created_at, amount
          from ${schema.fiatOrder}
          where type = 'deposit'
            and status = 'succeeded'
            and currency_code = ${active.code}
        ) successful_deposits
        group by user_id
      )
      select
        to_char(date_trunc('day', u.created_at), 'YYYY-MM-DD') as day,
        count(distinct u.id)::int as registered,
        count(distinct a.user_id)::int as attributed,
        count(distinct d.user_id)::int as depositors,
        coalesce(sum(d.amount), 0)::text as deposit_amount
      from ${schema.user} u
      left join ${schema.userAttribution} a on a.user_id = u.id
      left join deposits d on d.user_id = u.id
        and d.first_deposit_at >= u.created_at
        and d.first_deposit_at < u.created_at + interval '1 day'
      where u.fund_mode = 'real'
        and u.created_at >= ${from}
        and u.created_at < ${toExclusive}
        ${channelFilter}
      group by 1
      order by 1
    `),
    db.execute(sql`
      select
        to_char(date_trunc('day', u.created_at), 'YYYY-MM-DD') as day,
        count(distinct u.id) filter (where b.id is not null)::int as bettors,
        coalesce(sum(b.amount), 0)::text as bet_amount
      from ${schema.user} u
      left join ${schema.userAttribution} a on a.user_id = u.id
      left join ${schema.gameBet} b on b.user_id = u.id
        and b.currency = ${active.code}
        and b.created_at >= u.created_at
        and b.created_at < ${toExclusive}
      where u.fund_mode = 'real'
        and u.created_at >= ${from}
        and u.created_at < ${toExclusive}
        ${channelFilter}
      group by 1
      order by 1
    `),
  ])
  const betsByDay = new Map(
    betRows.rows.map((row) => {
      const record = row as Record<string, unknown>
      return [
        String(record.day),
        {
          betAmount: String(record.bet_amount ?? '0'),
          bettors: Number(record.bettors ?? 0),
        },
      ]
    }),
  )
  const days = signupRows.rows.map((row) => {
    const record = row as Record<string, unknown>
    const date = String(record.day)
    const bets = betsByDay.get(date)
    return {
      attributed: Number(record.attributed ?? 0),
      betAmount: formatAmount(BigInt(bets?.betAmount ?? '0'), active.decimals),
      bettors: bets?.bettors ?? 0,
      date,
      depositAmount: formatAmount(
        BigInt(String(record.deposit_amount ?? '0')),
        active.decimals,
      ),
      depositors: Number(record.depositors ?? 0),
      registered: Number(record.registered ?? 0),
    }
  })
  return {
    channelId: query.channelId ?? null,
    currency: active.code,
    days,
    from: query.from,
    generatedAt: new Date().toISOString(),
    to: query.to,
  }
}

export function registerAdminAcquisitionRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: () => listChannels(fastify.db),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetAcquisitionChannels',
      response: { 200: AdminAcquisitionChannelList, ...failures },
    },
    url: `${PREFIX}/channels`,
  })

  app.route({
    handler: async (request, reply) =>
      reply.code(201).send(await createChannel(fastify.db, request.body)),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateAcquisitionChannel,
      operationId: 'adminCreateAcquisitionChannel',
      response: { 201: AdminAcquisitionChannel, ...failures },
    },
    url: `${PREFIX}/channels`,
  })

  app.route({
    handler: (request) =>
      updateChannel(fastify.db, request.params.channelId, request.body),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateAcquisitionChannel,
      operationId: 'adminUpdateAcquisitionChannel',
      params: AdminAcquisitionChannelParams,
      response: { 200: AdminAcquisitionChannel, ...failures },
    },
    url: `${PREFIX}/channels/:channelId`,
  })

  app.route({
    handler: (request) => acquisitionReport(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetDailyAcquisitionReport',
      querystring: AdminAcquisitionReportQuery,
      response: { 200: AdminAcquisitionReport, ...failures },
    },
    url: `${PREFIX}/reports/daily`,
  })
}
