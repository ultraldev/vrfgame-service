import { randomUUID } from 'node:crypto'

import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { and, desc, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { domainError } from '@/lib/domain-errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { resourceFailures } from '@/lib/schemas'

import { AdminPageQuery, pageOffset } from './common'

const PREFIX = `${API_PREFIX}/admin/risk`
const Id = z.string().trim().min(1).max(256)
const failures = resourceFailures
const RiskStatus = z.enum(['open', 'reviewing', 'dismissed', 'actioned'])
const RiskSeverity = z.enum(['info', 'warning', 'critical'])
const RiskType = z.enum([
  'bet_rejected',
  'chargeback_debt',
  'admin_adjustment',
  'multi_account',
  'collusion',
  'bonus_abuse',
])
const ExclusionType = z.enum(['self_exclusion', 'cooling_off'])

export const AdminRiskEventsQuery = AdminPageQuery.extend({
  severity: RiskSeverity.optional(),
  status: RiskStatus.optional(),
  type: RiskType.optional(),
  userId: z.string().trim().min(1).max(256).optional(),
})

export const AdminRiskEvent = z.object({
  createdAt: z.iso.datetime(),
  details: z.record(z.string(), z.unknown()).nullable(),
  detector: z.string(),
  id: z.string(),
  referenceId: z.string().nullable(),
  referenceType: z.string().nullable(),
  resolutionReason: z.string().nullable(),
  resolvedAt: z.iso.datetime().nullable(),
  resolvedBy: z.string().nullable(),
  severity: z.string(),
  status: z.string(),
  type: z.string(),
  userId: z.string().nullable(),
})

export const AdminRiskEventList = z.object({
  items: z.array(AdminRiskEvent),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminRiskEventParams = z.object({
  eventId: z.string().trim().min(1).max(256),
})

export const AdminRiskEventUpdate = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  status: RiskStatus,
})

export const AdminExclusionsQuery = AdminPageQuery.extend({
  active: z.preprocess((value) => {
    if (value === 'true') {
      return true
    }
    if (value === 'false') {
      return false
    }
    return value
  }, z.boolean().optional()),
  type: ExclusionType.optional(),
  userId: z.string().trim().min(1).max(256).optional(),
})

export const AdminExclusion = z.object({
  active: z.boolean(),
  createdAt: z.iso.datetime(),
  createdBy: z.string().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  id: z.string(),
  liftedAt: z.iso.datetime().nullable(),
  reason: z.string().nullable(),
  startsAt: z.iso.datetime(),
  type: ExclusionType,
  userId: z.string(),
})

export const AdminExclusionList = z.object({
  items: z.array(AdminExclusion),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminExclusionParams = z.object({
  exclusionId: Id,
})

export const AdminCreateExclusion = z.object({
  expiresAt: z.iso.datetime().nullable().optional(),
  reason: z.string().trim().min(1).max(500),
  startsAt: z.iso.datetime().optional(),
  type: ExclusionType,
  userId: z.string().trim().min(1).max(256),
})

export const AdminExclusionLiftResult = z.object({
  id: z.string(),
})

z.globalRegistry.add(AdminRiskEvent, { id: 'AdminRiskEvent' })
z.globalRegistry.add(AdminRiskEventList, { id: 'AdminRiskEventList' })
z.globalRegistry.add(AdminExclusion, { id: 'AdminExclusion' })
z.globalRegistry.add(AdminExclusionList, { id: 'AdminExclusionList' })
z.globalRegistry.add(AdminExclusionLiftResult, {
  id: 'AdminExclusionLiftResult',
})

function eventRecord(row: typeof schema.riskEvent.$inferSelect) {
  return {
    createdAt: row.createdAt.toISOString(),
    details: row.details,
    detector: row.detector,
    id: row.id,
    referenceId: row.referenceId,
    referenceType: row.referenceType,
    resolutionReason: row.resolutionReason,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolvedBy,
    severity: row.severity,
    status: row.status,
    type: row.type,
    userId: row.userId,
  }
}

function exclusionRecord(row: typeof schema.userExclusion.$inferSelect) {
  return {
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    id: row.id,
    liftedAt: row.liftedAt?.toISOString() ?? null,
    reason: row.reason,
    startsAt: row.startsAt.toISOString(),
    type: ExclusionType.parse(row.type),
    userId: row.userId,
  }
}

function canTransition(from: string, to: string) {
  if (from === to) {
    return true
  }
  if (from === 'open') {
    return to === 'reviewing' || to === 'dismissed' || to === 'actioned'
  }
  if (from === 'reviewing') {
    return to === 'dismissed' || to === 'actioned'
  }
  return false
}

async function listEvents(db: Db, query: z.infer<typeof AdminRiskEventsQuery>) {
  const filters: SQL[] = []
  if (query.severity) {
    filters.push(eq(schema.riskEvent.severity, query.severity))
  }
  if (query.status) {
    filters.push(eq(schema.riskEvent.status, query.status))
  }
  if (query.type) {
    filters.push(eq(schema.riskEvent.type, query.type))
  }
  if (query.userId) {
    filters.push(eq(schema.riskEvent.userId, query.userId))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db.query.riskEvent.findMany({
      limit: query.pageSize,
      offset: pageOffset(query.page, query.pageSize),
      orderBy: [desc(schema.riskEvent.createdAt)],
      where,
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.riskEvent)
      .where(where),
  ])
  return {
    items: rows.map(eventRecord),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

async function getEvent(db: Db, eventId: string) {
  const row = await db.query.riskEvent.findFirst({
    where: eq(schema.riskEvent.id, eventId),
  })
  if (!row) {
    throw domainError(404, 'Risk event not found')
  }
  return eventRecord(row)
}

async function updateEvent(
  db: Db,
  eventId: string,
  actorUserId: string,
  input: z.infer<typeof AdminRiskEventUpdate>,
) {
  const existing = await db.query.riskEvent.findFirst({
    where: eq(schema.riskEvent.id, eventId),
  })
  if (!existing) {
    throw domainError(404, 'Risk event not found')
  }
  if (!canTransition(existing.status, input.status)) {
    throw domainError(
      409,
      `Risk event cannot transition from ${existing.status} to ${input.status}`,
    )
  }
  if (existing.status === input.status) {
    return eventRecord(existing)
  }
  const terminal = input.status === 'dismissed' || input.status === 'actioned'
  const [updated] = await db
    .update(schema.riskEvent)
    .set({
      resolutionReason: input.reason ?? existing.resolutionReason,
      resolvedAt: terminal ? new Date() : null,
      resolvedBy: terminal ? actorUserId : null,
      status: input.status,
    })
    .where(
      and(
        eq(schema.riskEvent.id, eventId),
        eq(schema.riskEvent.status, existing.status),
      ),
    )
    .returning()
  if (!updated) {
    throw domainError(
      409,
      'Risk event status changed while the update was applied',
    )
  }
  return eventRecord(updated)
}

async function listExclusions(
  db: Db,
  query: z.infer<typeof AdminExclusionsQuery>,
) {
  const filters: SQL[] = []
  if (query.active !== undefined) {
    filters.push(eq(schema.userExclusion.active, query.active))
  }
  if (query.type) {
    filters.push(eq(schema.userExclusion.type, query.type))
  }
  if (query.userId) {
    filters.push(eq(schema.userExclusion.userId, query.userId))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db.query.userExclusion.findMany({
      limit: query.pageSize,
      offset: pageOffset(query.page, query.pageSize),
      orderBy: [desc(schema.userExclusion.createdAt)],
      where,
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.userExclusion)
      .where(where),
  ])
  return {
    items: rows.map(exclusionRecord),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

async function createExclusion(
  db: Db,
  actorUserId: string,
  input: z.infer<typeof AdminCreateExclusion>,
) {
  const user = await db.query.user.findFirst({
    columns: { id: true },
    where: eq(schema.user.id, input.userId),
  })
  if (!user) {
    throw domainError(404, 'User not found')
  }
  const now = new Date()
  const startsAt = input.startsAt ? new Date(input.startsAt) : now
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null
  if (expiresAt && expiresAt <= startsAt) {
    throw domainError(400, 'expiresAt must be after startsAt')
  }
  return db.transaction(async (tx) => {
    const current = await tx.query.userExclusion.findFirst({
      where: and(
        eq(schema.userExclusion.userId, input.userId),
        eq(schema.userExclusion.type, input.type),
        eq(schema.userExclusion.active, true),
      ),
    })
    if (current) {
      throw domainError(409, `An active ${input.type} already exists`)
    }
    const [created] = await tx
      .insert(schema.userExclusion)
      .values({
        active: true,
        createdBy: actorUserId,
        expiresAt,
        id: randomUUID(),
        reason: input.reason,
        startsAt,
        type: input.type,
        userId: input.userId,
      })
      .returning()
    if (!created) {
      throw new Error('Failed to create exclusion')
    }
    return exclusionRecord(created)
  })
}

async function liftExclusion(db: Db, exclusionId: string) {
  const [lifted] = await db.transaction(async (tx) => {
    const row = await tx.query.userExclusion.findFirst({
      columns: { userId: true },
      where: eq(schema.userExclusion.id, exclusionId),
    })
    if (row) {
      await advisoryLock(tx, LOCK_KEYS.exclusions(row.userId))
    }
    return tx
      .update(schema.userExclusion)
      .set({ active: false, liftedAt: new Date() })
      .where(
        and(
          eq(schema.userExclusion.id, exclusionId),
          eq(schema.userExclusion.active, true),
        ),
      )
      .returning({ id: schema.userExclusion.id })
  })
  if (!lifted) {
    throw domainError(404, 'Active exclusion not found')
  }
  return lifted
}

export function registerAdminRiskRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: (request) => listEvents(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetRiskEvents',
      querystring: AdminRiskEventsQuery,
      response: { 200: AdminRiskEventList, ...failures },
    },
    url: `${PREFIX}/events`,
  })

  app.route({
    handler: (request) => getEvent(fastify.db, request.params.eventId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetRiskEvent',
      params: AdminRiskEventParams,
      response: { 200: AdminRiskEvent, ...failures },
    },
    url: `${PREFIX}/events/:eventId`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return updateEvent(
        fastify.db,
        request.params.eventId,
        user.id,
        request.body,
      )
    },
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminRiskEventUpdate,
      operationId: 'adminUpdateRiskEvent',
      params: AdminRiskEventParams,
      response: { 200: AdminRiskEvent, ...failures },
    },
    url: `${PREFIX}/events/:eventId`,
  })

  app.route({
    handler: (request) => listExclusions(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetRiskExclusions',
      querystring: AdminExclusionsQuery,
      response: { 200: AdminExclusionList, ...failures },
    },
    url: `${PREFIX}/exclusions`,
  })

  app.route({
    handler: async (request, reply) => {
      const { user } = fastify.auth.session(request)
      const created = await createExclusion(fastify.db, user.id, request.body)
      return reply.code(201).send(created)
    },
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateExclusion,
      operationId: 'adminCreateRiskExclusion',
      response: { 201: AdminExclusion, ...failures },
    },
    url: `${PREFIX}/exclusions`,
  })

  app.route({
    handler: (request) => liftExclusion(fastify.db, request.params.exclusionId),
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminLiftRiskExclusion',
      params: AdminExclusionParams,
      response: { 200: AdminExclusionLiftResult, ...failures },
    },
    url: `${PREFIX}/exclusions/:exclusionId`,
  })
}
