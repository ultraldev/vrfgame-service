import { fromNodeHeaders } from 'better-auth/node'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import { Server } from 'socket.io'

import { trustedCors } from '@/lib/cors'
import { assertSocketUserActive, requireSocketSession } from '@/lib/socket'
import type { AppSocket, AppSocketServer } from '@/lib/socket'
import {
  REALTIME_CHANNEL,
  SOCKET_EVENTS,
  userChannel,
  parseRealtimeMessage,
} from '@/lib/socket-events'
import { balanceSnapshot } from '@/modules/wallet/service'

const SESSION_REVALIDATE_MS = 60_000

declare module 'fastify' {
  interface FastifyInstance {
    attachSocket: () => Promise<void>
    io: AppSocketServer | null
  }
}

function socketPlugin(fastify: FastifyInstance, _options: unknown) {
  let io: AppSocketServer | null = null
  let subscribed = false

  function handleEngineRequest(request: FastifyRequest, reply: FastifyReply) {
    const engine = fastify.io?.engine
    if (!engine) {
      reply.code(503).send({
        error: 'Service Unavailable',
        message: 'Socket server unavailable',
        statusCode: 503,
      })
      return
    }

    reply.hijack()
    engine.handleRequest(request.raw, reply.raw)
  }

  function relay(channel: string, raw: string) {
    if (channel !== REALTIME_CHANNEL || !io) {
      return
    }
    try {
      const message = parseRealtimeMessage(raw)
      if (!message) {
        fastify.log.warn('Discarded malformed realtime message')
        return
      }
      if (message.userId) {
        io.to(userChannel(message.userId)).emit(message.event, message.data)
      } else if (message.room) {
        io.to(message.room).emit(message.event, message.data)
      } else {
        io.emit(message.event, message.data)
      }
    } catch (error) {
      fastify.log.warn({ err: error }, 'Failed to relay realtime message')
    }
  }

  fastify.decorate('io', null)
  fastify.decorate('attachSocket', async () => {
    if (fastify.config.NODE_ENV === 'test' || io) {
      return
    }

    io = new Server(fastify.server, {
      cors: trustedCors(fastify.config.TRUSTED_ORIGINS),
      path: '/ws',
      serveClient: false,
    })
    fastify.io = io

    io.engine.on('connection_error', (error) => {
      fastify.log.warn(
        { code: error.code, message: error.message },
        'Socket.IO connection error',
      )
    })

    io.use(async (client, next) => {
      try {
        const session = await fastify.auth.api.getSession({
          headers: fromNodeHeaders(client.handshake.headers),
        })
        if (!session) {
          return next()
        }
        const user = session.user
        try {
          assertSocketUserActive(user)
        } catch (error) {
          fastify.log.warn(
            {
              code:
                error instanceof Error && 'code' in error
                  ? error.code
                  : 'SocketAuthRejected',
              origin: client.handshake.headers.origin,
              socketId: client.id,
              userId: user.id,
            },
            'Socket connection rejected',
          )
          return next(
            error instanceof Error ? error : new Error('Authentication failed'),
          )
        }
        client.data.session = session
        await client.join(userChannel(user.id))
        return next()
      } catch (error) {
        fastify.log.warn(
          {
            err: error,
            origin: client.handshake.headers.origin,
            socketId: client.id,
          },
          'Socket authentication failed',
        )
        return next(
          error instanceof Error ? error : new Error('Authentication failed'),
        )
      }
    })

    io.on('connection', (client: AppSocket) => {
      const session = client.data.session
      let sessionTimer: NodeJS.Timeout | null = null
      fastify.log.debug(
        {
          origin: client.handshake.headers.origin,
          socketId: client.id,
          transport: client.conn.transport.name,
          userId: session?.user.id ?? null,
        },
        'Socket connected',
      )
      if (session) {
        sessionTimer = setInterval(() => {
          void requireSocketSession(fastify, client).catch(() => {
            client.disconnect(true)
          })
        }, SESSION_REVALIDATE_MS)
        void (async () => {
          try {
            const balance = await balanceSnapshot(fastify.db, session.user.id)
            client.emit(SOCKET_EVENTS.connected, {
              balance,
              userId: session.user.id,
            })
          } catch (error) {
            fastify.log.warn({ err: error }, 'Failed to emit wallet snapshot')
          }
        })()
      }

      client.on(SOCKET_EVENTS.ping, () => {
        client.emit(SOCKET_EVENTS.pong, {
          ts: Date.now(),
          userId: session?.user.id ?? null,
        })
      })

      client.on('disconnect', (reason) => {
        if (sessionTimer) {
          clearInterval(sessionTimer)
        }
        fastify.log.debug(
          {
            origin: client.handshake.headers.origin,
            reason,
            socketId: client.id,
            transport: client.conn.transport.name,
            userId: session?.user.id ?? null,
          },
          'Socket disconnected',
        )
      })
    })

    fastify.redisSubscriber.on('message', relay)
    await fastify.redisSubscriber.subscribe(REALTIME_CHANNEL)
    subscribed = true
    fastify.log.info(
      {
        path: io.path(),
        redisChannel: REALTIME_CHANNEL,
        transports: io.engine.opts.transports,
      },
      'Socket.IO server ready',
    )
  })

  // Fastify's localhost dual-stack mode creates a secondary HTTP server without
  // Socket.IO's request wrapper. Intercept before body parsing so polling still
  // reaches the same Engine.IO server.
  //
  // The hijack runs in `onRequest` only: once the reply is hijacked Fastify
  // skips the remaining lifecycle, so the same function must not also be the
  // route handler.
  for (const url of ['/ws', '/ws/*']) {
    fastify.route({
      // The reply is hijacked in `onRequest`; a handler that returns nothing is
      // only here because Fastify requires both.
      handler: () => null,
      method: ['GET', 'POST', 'OPTIONS'],
      onRequest: handleEngineRequest,
      schema: { hide: true },
      url,
    })
  }

  fastify.addHook('onClose', async () => {
    if (!io) {
      return
    }
    fastify.redisSubscriber.off('message', relay)
    if (subscribed) {
      await fastify.redisSubscriber.unsubscribe(REALTIME_CHANNEL)
    }
    await io.close()
  })
}

export default fp(socketPlugin, { name: 'socket' })
