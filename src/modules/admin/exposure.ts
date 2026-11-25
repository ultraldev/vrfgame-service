import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import type * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { currency as findCurrency } from '@/lib/currency'
import { formatAmount } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'
import {
  exposureHistory,
  latestExposure,
  takeExposureSnapshot,
} from '@/modules/risk/exposure'

import { AdminPageQuery } from './common'

const PREFIX = `${API_PREFIX}/admin/risk/exposure`
const failures = resourceFailures

export const AdminExposureQuery = AdminPageQuery.extend({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
})

export const AdminExposureSnapshotInput = z.object({
  currency: z.string().trim().min(1).max(16).optional(),
})

export const AdminExposureCurrency = z.object({
  activeBets: z.string(),
  currency: z.string(),
  decimals: z.number().int(),
  lockedBalance: z.string(),
  lockedForBets: z.string(),
  lockedForWithdrawals: z.string(),
  lockedOther: z.string(),
  netExposure: z.string(),
  potentialPayout: z.string(),
})

export const AdminExposureSnapshot = z.object({
  byCurrency: z.array(AdminExposureCurrency),
  createdAt: z.iso.datetime(),
  id: z.string(),
  reportingCurrency: z.string(),
  snapshotAt: z.iso.datetime(),
  totals: z.object({
    activeBets: z.number().int().nonnegative(),
    lockedBalance: z.string(),
    lockedForBets: z.string(),
    lockedForWithdrawals: z.string(),
    lockedOther: z.string(),
    netExposure: z.string(),
    potentialPayout: z.string(),
  }),
})

export const AdminExposureHistory = z.object({
  items: z.array(AdminExposureSnapshot),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

z.globalRegistry.add(AdminExposureCurrency, {
  id: 'AdminExposureCurrency',
})
z.globalRegistry.add(AdminExposureSnapshot, {
  id: 'AdminExposureSnapshot',
})
z.globalRegistry.add(AdminExposureHistory, {
  id: 'AdminExposureHistory',
})

async function serializeSnapshot(
  db: Db,
  row: typeof schema.platformExposure.$inferSelect,
) {
  const currencies = await db.query.currency.findMany({
    columns: { code: true, decimals: true },
  })
  const decimals = new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )
  const reporting = row.currencyBreakdown.reportingCurrency
  function format(amount: bigint, currency: string) {
    return formatAmount(amount, decimals.get(currency) ?? 0)
  }
  return {
    byCurrency: Object.entries(row.currencyBreakdown.byCurrency)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([currency, figures]) => {
        const scale = decimals.get(currency) ?? 0
        return {
          activeBets: formatAmount(BigInt(figures.activeBets), scale),
          currency,
          decimals: scale,
          lockedBalance: formatAmount(BigInt(figures.lockedBalance), scale),
          lockedForBets: formatAmount(BigInt(figures.lockedForBets), scale),
          lockedForWithdrawals: formatAmount(
            BigInt(figures.lockedForWithdrawals),
            scale,
          ),
          lockedOther: formatAmount(BigInt(figures.lockedOther), scale),
          netExposure: formatAmount(BigInt(figures.netExposure), scale),
          potentialPayout: formatAmount(BigInt(figures.potentialPayout), scale),
        }
      }),
    createdAt: row.createdAt.toISOString(),
    id: row.id,
    reportingCurrency: reporting,
    snapshotAt: row.snapshotAt.toISOString(),
    totals: {
      activeBets: Number(row.totalActiveBets),
      lockedBalance: format(row.totalLockedBalance, reporting),
      lockedForBets: format(row.totalLockedForBets, reporting),
      lockedForWithdrawals: format(row.totalLockedForWithdrawals, reporting),
      lockedOther: format(row.totalLockedOther, reporting),
      netExposure: format(row.netExposure, reporting),
      potentialPayout: format(row.totalPotentialPayout, reporting),
    },
  }
}

export function registerAdminExposureRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: async () => {
      const row = await latestExposure(fastify.db)
      return row ? serializeSnapshot(fastify.db, row) : null
    },
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetLatestExposure',
      response: { 200: AdminExposureSnapshot.nullable(), ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: async (request) => {
      const result = await exposureHistory(fastify.db, request.query)
      return {
        items: await Promise.all(
          result.rows.map((row) => serializeSnapshot(fastify.db, row)),
        ),
        page: request.query.page,
        pageSize: request.query.pageSize,
        total: result.total,
      }
    },
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetExposureSnapshots',
      querystring: AdminExposureQuery,
      response: { 200: AdminExposureHistory, ...failures },
    },
    url: `${PREFIX}/snapshots`,
  })

  app.route({
    handler: async (request, reply) => {
      const active = await findCurrency(fastify.db, request.body?.currency)
      const row = await takeExposureSnapshot(fastify.db, active.code)
      return reply.code(201).send(await serializeSnapshot(fastify.db, row))
    },
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminExposureSnapshotInput.optional(),
      operationId: 'adminCreateExposureSnapshot',
      response: { 201: AdminExposureSnapshot, ...failures },
    },
    url: `${PREFIX}/snapshots`,
  })
}
