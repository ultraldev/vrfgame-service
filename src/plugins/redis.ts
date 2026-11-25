import { setTimeout as delay } from 'node:timers/promises'

import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'
import Redis from 'ioredis'

interface Options {
  url: string
}

declare module 'fastify' {
  interface FastifyInstance {
    redis: Redis
    redisSubscriber: Redis
  }
}

const SHUTDOWN_TIMEOUT_MS = 2000

/**
 * Flushes a connection, then forces it closed if the server does not answer in
 * time. `disconnect()` alone resolves immediately and can drop queued commands,
 * while an unanswerable `quit()` can block shutdown forever.
 */
async function closeClient(client: Redis) {
  try {
    await Promise.race([client.quit(), delay(SHUTDOWN_TIMEOUT_MS)])
  } catch {
    // Fall through to the forced close below.
  }
  if (client.status !== 'end') {
    client.disconnect()
  }
}

function redis(fastify: FastifyInstance, options: Options) {
  const client = new Redis(options.url, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  })
  const subscriber = new Redis(options.url, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  })

  fastify.decorate('redis', client)
  fastify.decorate('redisSubscriber', subscriber)
  fastify.addHook('onClose', async () => {
    await Promise.all([closeClient(subscriber), closeClient(client)])
  })
}

export default fp(redis, { name: 'redis' })
