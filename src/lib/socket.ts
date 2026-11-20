import { and, eq, gt } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { DefaultEventsMap, Socket, Server } from 'socket.io'

import * as schema from '@/db/schema'
import type { Auth } from '@/lib/auth'
import { domainError, forbidden } from '@/lib/domain-errors'

export type AuthSession = Auth['$Infer']['Session']
export interface SocketData {
  session?: AuthSession
}

export type AppSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SocketData
>
export type AppSocketServer = Server<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  SocketData
>

interface SocketUserState {
  banExpires?: Date | string | null
  banned?: boolean | null
  fundMode?: string | null
  operatorExpiresAt?: Date | string | null
}

export function assertSocketUserActive(user: SocketUserState) {
  if (
    user.fundMode === 'virtual' &&
    user.operatorExpiresAt &&
    new Date(user.operatorExpiresAt).getTime() <= Date.now()
  ) {
    throw forbidden('This operator account has expired', {
      code: 'virtual_account_expired',
    })
  }
  if (
    user.banned &&
    (!user.banExpires || new Date(user.banExpires).getTime() > Date.now())
  ) {
    throw forbidden('Account is banned', { code: 'user_banned' })
  }
}

export function socketAckError(error: unknown) {
  if (!(error instanceof Error)) {
    return {
      error: { code: 'unknown_error', message: 'Unknown error' },
      ok: false as const,
    }
  }

  // Structural narrowing instead of asserting a custom error shape onto `Error`.
  const statusCode =
    'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode
      : 500
  let message = error.message
  if (statusCode >= 500) {
    message = 'Internal Server Error'
  }
  return {
    error: {
      code:
        'code' in error && typeof error.code === 'string'
          ? error.code
          : `HTTP_${statusCode}`,
      message,
    },
    ok: false as const,
  }
}

export async function requireSocketSession(
  fastify: FastifyInstance,
  client: AppSocket,
) {
  const session = client.data.session
  if (!session) {
    throw domainError(401, 'Authentication required', { code: 'Unauthorized' })
  }
  if (new Date(session.session.expiresAt).getTime() <= Date.now()) {
    throw domainError(401, 'Session expired', { code: 'Unauthorized' })
  }

  const activeSession = await fastify.db.query.session.findFirst({
    columns: { id: true },
    where: and(
      eq(schema.session.id, session.session.id),
      gt(schema.session.expiresAt, new Date()),
    ),
  })
  if (!activeSession) {
    throw domainError(401, 'Session expired', { code: 'Unauthorized' })
  }

  const user = await fastify.db.query.user.findFirst({
    columns: {
      banExpires: true,
      banned: true,
      fundMode: true,
      operatorExpiresAt: true,
    },
    where: eq(schema.user.id, session.user.id),
  })
  if (!user) {
    throw domainError(401, 'Authentication required', { code: 'Unauthorized' })
  }
  assertSocketUserActive(user)
  return session
}

export async function checkSocketRateLimit(
  fastify: FastifyInstance,
  key: string,
  limit: number,
) {
  const bucket = Math.floor(Date.now() / 60_000)
  const redisKey = `ws:rate:${key}:${bucket}`
  const hits = await fastify.redis.incr(redisKey)
  if (hits === 1) {
    await fastify.redis.expire(redisKey, 60)
  }
  return hits <= limit
}
