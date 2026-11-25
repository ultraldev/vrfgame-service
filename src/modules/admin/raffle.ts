import { randomUUID } from 'node:crypto'

import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { currency as findCurrency } from '@/lib/currency'
import { domainError } from '@/lib/domain-errors'
import { formatAmount, parseAmount } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'
import {
  computeRaffleCapacity,
  RAFFLE_CATEGORIES,
  RAFFLE_SHARE_PRICE,
} from '@/modules/raffle/util'
import {
  claimUploadInTransaction,
  detachUploadsForResources,
} from '@/modules/uploads/service'
import type { Storage } from '@/plugins/storage'

import { AdminPageQuery, DecimalAmount, pageOffset } from './common'

const PREFIX = `${API_PREFIX}/admin/raffles`
const Id = z.string().trim().min(1).max(256)
const failures = resourceFailures
const RaffleCategory = z.enum(RAFFLE_CATEGORIES)
const RaffleStatus = z.enum(['active', 'inactive'])
const RaffleTag = z.enum(['new', 'hot'])
const Slug = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)

export const AdminRafflesQuery = AdminPageQuery.extend({
  category: RaffleCategory.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  status: RaffleStatus.optional(),
})

export const AdminRaffleSku = z.object({
  category: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  description: z.string().nullable(),
  durationSec: z.number().int().positive(),
  earlyWindowSec: z.number().int().positive(),
  giftCapBps: z.number().int().nonnegative(),
  id: z.string(),
  imageUrl: z.string().nullable(),
  name: z.string(),
  payoutAmount: z.string(),
  sortOrder: z.number().int(),
  status: z.string(),
  tag: z.string().nullable(),
  tauBps: z.number().int().positive(),
  tauEarlyBps: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
})

export const AdminRaffleList = z.object({
  items: z.array(AdminRaffleSku),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminRaffleParams = z.object({
  raffleId: Id,
})

const SkuFields = {
  category: RaffleCategory,
  description: z.string().trim().min(1).max(1000).nullable().optional(),
  durationSec: z.number().int().min(60).max(2_592_000),
  earlyWindowSec: z.number().int().min(1).max(86_400),
  giftCapBps: z.number().int().min(0).max(10_000),
  imageUploadId: z.uuid().optional(),
  name: z.string().trim().min(1).max(128),
  payoutAmount: DecimalAmount,
  payoutCurrency: z.string().trim().min(2).max(10),
  slug: Slug,
  sortOrder: z.number().int().default(0),
  status: RaffleStatus.default('active'),
  tag: RaffleTag.nullable().optional(),
  tauBps: z.number().int().min(1).max(10_000),
  tauEarlyBps: z.number().int().min(0).max(10_000),
} as const

export const AdminCreateRaffle = z.object(SkuFields).strict()
export const AdminUpdateRaffle = z
  .object({
    category: RaffleCategory.optional(),
    description: z.string().trim().min(1).max(1000).nullable().optional(),
    durationSec: z.number().int().min(60).max(2_592_000).optional(),
    earlyWindowSec: z.number().int().min(1).max(86_400).optional(),
    giftCapBps: z.number().int().min(0).max(10_000).optional(),
    imageUploadId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(128).optional(),
    payoutAmount: DecimalAmount.optional(),
    payoutCurrency: z.string().trim().min(2).max(10).optional(),
    slug: Slug.optional(),
    sortOrder: z.number().int().optional(),
    status: RaffleStatus.optional(),
    tag: RaffleTag.nullable().optional(),
    tauBps: z.number().int().min(1).max(10_000).optional(),
    tauEarlyBps: z.number().int().min(0).max(10_000).optional(),
  })
  .strict()
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminRaffleRoundsQuery = AdminPageQuery.extend({
  status: z.enum(['open', 'drawing', 'settled', 'voided']).optional(),
})

export const AdminRaffleRound = z.object({
  capacity: z.number().int(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  endsAt: z.iso.datetime(),
  id: z.string(),
  payoutAmount: z.string(),
  roundNumber: z.number().int().positive(),
  sharePrice: z.string(),
  sold: z.number().int(),
  startsAt: z.iso.datetime(),
  status: z.string(),
  winnerIsPlatform: z.boolean(),
  winnerUserId: z.string().nullable(),
  winningNumber: z.number().int().nullable(),
})

export const AdminRaffleRoundList = z.object({
  items: z.array(AdminRaffleRound),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

z.globalRegistry.add(AdminRaffleSku, { id: 'AdminRaffleSku' })
z.globalRegistry.add(AdminRaffleList, { id: 'AdminRaffleList' })
z.globalRegistry.add(AdminRaffleRound, { id: 'AdminRaffleRound' })
z.globalRegistry.add(AdminRaffleRoundList, { id: 'AdminRaffleRoundList' })

async function skuRecord(db: Db, row: typeof schema.raffleSku.$inferSelect) {
  const active = await findCurrency(db, row.payoutCurrency)
  return {
    category: row.category,
    createdAt: row.createdAt.toISOString(),
    currency: row.payoutCurrency,
    decimals: active.decimals,
    description: row.description,
    durationSec: row.durationSec,
    earlyWindowSec: row.earlyWindowSec,
    giftCapBps: row.giftCapBps,
    id: row.id,
    imageUrl: row.imageUrl,
    name: row.name,
    payoutAmount: formatAmount(row.payoutAmount, active.decimals),
    sortOrder: row.sortOrder,
    status: row.status,
    tag: row.tag,
    tauBps: row.tauBps,
    tauEarlyBps: row.tauEarlyBps,
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function listRaffles(db: Db, query: z.infer<typeof AdminRafflesQuery>) {
  const filters: SQL[] = []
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
  if (query.status) {
    filters.push(eq(schema.raffleSku.status, query.status))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db.query.raffleSku.findMany({
      limit: query.pageSize,
      offset: pageOffset(query.page, query.pageSize),
      orderBy: [asc(schema.raffleSku.sortOrder), asc(schema.raffleSku.slug)],
      where,
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.raffleSku)
      .where(where),
  ])
  return {
    items: await Promise.all(rows.map((row) => skuRecord(db, row))),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

async function getRaffle(db: Db, skuId: string) {
  const row = await db.query.raffleSku.findFirst({
    where: eq(schema.raffleSku.id, skuId),
  })
  if (!row) {
    throw domainError(404, 'Raffle not found')
  }
  return skuRecord(db, row)
}

function assertRoundCapacity(
  payoutAmount: bigint,
  decimals: number,
  tauBps: number,
) {
  const sharePrice = parseAmount(RAFFLE_SHARE_PRICE, decimals)
  const capacity = computeRaffleCapacity(payoutAmount, sharePrice, tauBps)
  if (capacity < 1 || capacity > 2_147_483_647) {
    throw domainError(400, 'Raffle capacity is out of range')
  }
}

function raffleSkuPatch(
  input: z.infer<typeof AdminUpdateRaffle>,
  currency: typeof schema.currency.$inferSelect,
  payoutAmount: bigint,
) {
  return {
    ...(input.category === undefined ? {} : { category: input.category }),
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    ...(input.durationSec === undefined
      ? {}
      : { durationSec: input.durationSec }),
    ...(input.earlyWindowSec === undefined
      ? {}
      : { earlyWindowSec: input.earlyWindowSec }),
    ...(input.giftCapBps === undefined ? {} : { giftCapBps: input.giftCapBps }),
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.payoutAmount === undefined ? {} : { payoutAmount }),
    ...(input.payoutCurrency === undefined
      ? {}
      : { payoutCurrency: currency.code }),
    ...(input.slug === undefined ? {} : { slug: input.slug }),
    ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }),
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.tag === undefined ? {} : { tag: input.tag }),
    ...(input.tauBps === undefined ? {} : { tauBps: input.tauBps }),
    ...(input.tauEarlyBps === undefined
      ? {}
      : { tauEarlyBps: input.tauEarlyBps }),
  }
}

async function createRaffle(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  input: z.infer<typeof AdminCreateRaffle>,
) {
  const active = await findCurrency(db, input.payoutCurrency)
  const payoutAmount = parseAmount(input.payoutAmount, active.decimals)
  assertRoundCapacity(payoutAmount, active.decimals, input.tauBps)
  const skuId = randomUUID()
  const [created] = await db.transaction(async (tx) => {
    const upload =
      input.imageUploadId === undefined
        ? undefined
        : await claimUploadInTransaction(tx, storage, {
            purpose: 'admin',
            resourceId: skuId,
            resourceType: 'raffle_sku',
            uploadId: input.imageUploadId,
          })
    return tx
      .insert(schema.raffleSku)
      .values({
        category: input.category,
        description: input.description ?? null,
        durationSec: input.durationSec,
        earlyWindowSec: input.earlyWindowSec,
        giftCapBps: input.giftCapBps,
        id: skuId,
        imageUrl: upload?.url ?? null,
        name: input.name,
        payoutAmount,
        payoutCurrency: active.code,
        slug: input.slug,
        sortOrder: input.sortOrder,
        status: input.status,
        tag: input.tag ?? null,
        tauBps: input.tauBps,
        tauEarlyBps: input.tauEarlyBps,
      })
      .returning()
  })
  if (!created) {
    throw new Error('Failed to create raffle')
  }
  return skuRecord(db, created)
}

async function updateRaffle(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  skuId: string,
  input: z.infer<typeof AdminUpdateRaffle>,
) {
  const existing = await db.query.raffleSku.findFirst({
    where: eq(schema.raffleSku.id, skuId),
  })
  if (!existing) {
    throw domainError(404, 'Raffle not found')
  }
  const currency = input.payoutCurrency
    ? await findCurrency(db, input.payoutCurrency)
    : await findCurrency(db, existing.payoutCurrency)
  const payoutAmount =
    input.payoutAmount === undefined
      ? existing.payoutAmount
      : parseAmount(input.payoutAmount, currency.decimals)
  assertRoundCapacity(
    payoutAmount,
    currency.decimals,
    input.tauBps ?? existing.tauBps,
  )
  const [updated] = await db.transaction(async (tx) => {
    let imageUrl: string | null | undefined
    if (input.imageUploadId === undefined) {
      imageUrl = undefined
    } else if (input.imageUploadId === null) {
      await detachUploadsForResources(tx, 'raffle_sku', [skuId])
      imageUrl = null
    } else {
      await detachUploadsForResources(tx, 'raffle_sku', [skuId])
      const claimed = await claimUploadInTransaction(tx, storage, {
        purpose: 'admin',
        resourceId: skuId,
        resourceType: 'raffle_sku',
        uploadId: input.imageUploadId,
      })
      imageUrl = claimed.url
    }
    return tx
      .update(schema.raffleSku)
      .set({
        ...raffleSkuPatch(input, currency, payoutAmount),
        ...(imageUrl === undefined ? {} : { imageUrl }),
        updatedAt: new Date(),
      })
      .where(eq(schema.raffleSku.id, skuId))
      .returning()
  })
  if (!updated) {
    throw domainError(404, 'Raffle not found')
  }
  return skuRecord(db, updated)
}

async function deleteRaffle(db: Db, skuId: string) {
  const [round] = await db
    .select({ id: schema.raffleRound.id })
    .from(schema.raffleRound)
    .where(eq(schema.raffleRound.skuId, skuId))
    .limit(1)
  if (round) {
    throw domainError(409, 'Cannot delete a raffle with rounds')
  }
  const [deleted] = await db.transaction(async (tx) => {
    await detachUploadsForResources(tx, 'raffle_sku', [skuId])
    return tx
      .delete(schema.raffleSku)
      .where(eq(schema.raffleSku.id, skuId))
      .returning({ id: schema.raffleSku.id })
  })
  if (!deleted) {
    throw domainError(404, 'Raffle not found')
  }
  return deleted
}

async function listRounds(
  db: Db,
  skuId: string,
  query: z.infer<typeof AdminRaffleRoundsQuery>,
) {
  const sku = await db.query.raffleSku.findFirst({
    where: eq(schema.raffleSku.id, skuId),
  })
  if (!sku) {
    throw domainError(404, 'Raffle not found')
  }
  const active = await findCurrency(db, sku.payoutCurrency)
  const filters: SQL[] = [eq(schema.raffleRound.skuId, skuId)]
  if (query.status) {
    filters.push(eq(schema.raffleRound.status, query.status))
  }
  const where = and(...filters)
  const [rows, [counted]] = await Promise.all([
    db.query.raffleRound.findMany({
      limit: query.pageSize,
      offset: pageOffset(query.page, query.pageSize),
      orderBy: [desc(schema.raffleRound.roundNumber)],
      where,
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.raffleRound)
      .where(where),
  ])
  return {
    items: rows.map((row) => ({
      capacity: row.capacity,
      createdAt: row.createdAt.toISOString(),
      currency: row.payoutCurrency,
      decimals: active.decimals,
      endsAt: row.endsAt.toISOString(),
      id: row.id,
      payoutAmount: formatAmount(row.payoutAmount, active.decimals),
      roundNumber: row.roundNumber,
      sharePrice: formatAmount(row.sharePrice, active.decimals),
      sold: row.sold,
      startsAt: row.startsAt.toISOString(),
      status: row.status,
      winnerIsPlatform: row.winnerIsPlatform,
      winnerUserId: row.winnerUserId,
      winningNumber: row.winningNumber,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export function registerAdminRaffleRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: (request) => listRaffles(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetRaffles',
      querystring: AdminRafflesQuery,
      response: { 200: AdminRaffleList, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: async (request, reply) =>
      reply
        .code(201)
        .send(await createRaffle(fastify.db, fastify.storage, request.body)),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateRaffle,
      operationId: 'adminCreateRaffle',
      response: { 201: AdminRaffleSku, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => getRaffle(fastify.db, request.params.raffleId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetRaffle',
      params: AdminRaffleParams,
      response: { 200: AdminRaffleSku, ...failures },
    },
    url: `${PREFIX}/:raffleId`,
  })

  app.route({
    handler: (request) =>
      updateRaffle(
        fastify.db,
        fastify.storage,
        request.params.raffleId,
        request.body,
      ),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateRaffle,
      operationId: 'adminUpdateRaffle',
      params: AdminRaffleParams,
      response: { 200: AdminRaffleSku, ...failures },
    },
    url: `${PREFIX}/:raffleId`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteRaffle(fastify.db, request.params.raffleId)
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteRaffle',
      params: AdminRaffleParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/:raffleId`,
  })

  app.route({
    handler: (request) =>
      listRounds(fastify.db, request.params.raffleId, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetRaffleRounds',
      params: AdminRaffleParams,
      querystring: AdminRaffleRoundsQuery,
      response: { 200: AdminRaffleRoundList, ...failures },
    },
    url: `${PREFIX}/:raffleId/rounds`,
  })
}
