import { randomUUID } from 'node:crypto'

import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { resourceFailures } from '@/lib/schemas'

import { AdminPageQuery, objectRecord, pageOffset } from './common'

const PREFIX = `${API_PREFIX}/admin/audit`
const failures = resourceFailures
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export const AdminAuditQuery = AdminPageQuery.extend({
  action: z.string().trim().min(1).max(128).optional(),
  actorUserId: z.string().trim().min(1).max(256).optional(),
  from: z.iso.datetime().optional(),
  resourceId: z.string().trim().min(1).max(256).optional(),
  resourceType: z.string().trim().min(1).max(128).optional(),
  to: z.iso.datetime().optional(),
})

export const AdminAuditEntry = z.object({
  action: z.string(),
  actorEmail: z.string().nullable(),
  actorName: z.string().nullable(),
  actorUserId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  id: z.string(),
  ipAddress: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  method: z.string(),
  path: z.string(),
  requestId: z.string().nullable(),
  resourceId: z.string().nullable(),
  resourceType: z.string().nullable(),
  statusCode: z.number().int(),
  userAgent: z.string().nullable(),
})

export const AdminAuditList = z.object({
  items: z.array(AdminAuditEntry),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

z.globalRegistry.add(AdminAuditEntry, { id: 'AdminAuditEntry' })
z.globalRegistry.add(AdminAuditList, { id: 'AdminAuditList' })

function firstString(value: unknown) {
  if (typeof value === 'string') {
    return value
  }
  if (!value || typeof value !== 'object') {
    return null
  }
  for (const entry of Object.values(value)) {
    if (typeof entry === 'string' && entry.length > 0) {
      return entry
    }
  }
  return null
}

function auditResource(request: FastifyRequest) {
  const route = request.routeOptions.url ?? request.url
  const segments = route.split('/').filter(Boolean)
  const adminIndex = segments.indexOf('admin')
  const resourceType = segments[adminIndex + 1] ?? null
  return {
    resourceId: firstString(request.params),
    resourceType,
  }
}

export async function recordAdminAudit(
  db: Db,
  request: FastifyRequest,
  statusCode: number,
) {
  if (READ_METHODS.has(request.method)) {
    return
  }
  const resource = auditResource(request)
  const operationId = request.routeOptions.schema?.operationId
  await db.insert(schema.adminAuditLog).values({
    action:
      typeof operationId === 'string'
        ? operationId
        : `${request.method} ${request.routeOptions.url ?? request.url}`,
    actorUserId: request.user?.id ?? null,
    id: randomUUID(),
    ipAddress: request.ip,
    metadata: {
      statusCode,
    },
    method: request.method,
    path: request.url,
    requestId: request.id,
    resourceId: resource.resourceId,
    resourceType: resource.resourceType,
    statusCode,
    userAgent:
      typeof request.headers['user-agent'] === 'string'
        ? request.headers['user-agent']
        : null,
  })
}

export function registerAdminAuditHook(fastify: FastifyInstance) {
  fastify.addHook('onResponse', async (request, reply) => {
    if (
      !request.url.startsWith(`${API_PREFIX}/admin/`) ||
      !request.user ||
      reply.statusCode < 200 ||
      reply.statusCode >= 300
    ) {
      return
    }
    try {
      await recordAdminAudit(fastify.db, request, reply.statusCode)
    } catch (error) {
      request.log.error({ err: error }, 'Failed to write admin audit log')
    }
  })
}

async function listAudit(db: Db, query: z.infer<typeof AdminAuditQuery>) {
  const filters: SQL[] = []
  if (query.action) {
    filters.push(eq(schema.adminAuditLog.action, query.action))
  }
  if (query.actorUserId) {
    filters.push(eq(schema.adminAuditLog.actorUserId, query.actorUserId))
  }
  if (query.from) {
    filters.push(gte(schema.adminAuditLog.createdAt, new Date(query.from)))
  }
  if (query.resourceId) {
    filters.push(eq(schema.adminAuditLog.resourceId, query.resourceId))
  }
  if (query.resourceType) {
    filters.push(eq(schema.adminAuditLog.resourceType, query.resourceType))
  }
  if (query.to) {
    filters.push(lt(schema.adminAuditLog.createdAt, new Date(query.to)))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        actor: { email: schema.user.email, name: schema.user.name },
        entry: schema.adminAuditLog,
      })
      .from(schema.adminAuditLog)
      .leftJoin(
        schema.user,
        eq(schema.user.id, schema.adminAuditLog.actorUserId),
      )
      .where(where)
      .orderBy(desc(schema.adminAuditLog.createdAt))
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.adminAuditLog)
      .where(where),
  ])
  return {
    items: rows.map(({ actor, entry }) => ({
      action: entry.action,
      actorEmail: actor?.email ?? null,
      actorName: actor?.name ?? null,
      actorUserId: entry.actorUserId,
      createdAt: entry.createdAt.toISOString(),
      id: entry.id,
      ipAddress: entry.ipAddress,
      metadata: entry.metadata === null ? null : objectRecord(entry.metadata),
      method: entry.method,
      path: entry.path,
      requestId: entry.requestId,
      resourceId: entry.resourceId,
      resourceType: entry.resourceType,
      statusCode: entry.statusCode,
      userAgent: entry.userAgent,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export function registerAdminAuditRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: (request) => listAudit(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetAuditEntries',
      querystring: AdminAuditQuery,
      response: { 200: AdminAuditList, ...failures },
    },
    url: `${PREFIX}/events`,
  })
}
