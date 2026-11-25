import { drizzle } from 'drizzle-orm/node-postgres'
import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'
import { Pool } from 'pg'

import type { Db } from '@/db'
import * as schema from '@/db/schema'

interface Options {
  connectionString: string
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Db
    pool: Pool
  }
}

/**
 * Bounded pool settings. The pg defaults allow ten connections with no acquire
 * timeout and no idle reaping, so a saturated pool turns every request into an
 * unbounded wait instead of a fast 503.
 */
const POOL_MAX = 10
const POOL_CONNECTION_TIMEOUT_MS = 5000
const POOL_IDLE_TIMEOUT_MS = 30_000

function database(fastify: FastifyInstance, options: Options) {
  const pool = new Pool({
    connectionString: options.connectionString,
    connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
    max: POOL_MAX,
  })

  // An idle client emitting an error must not become an unhandled 'error'
  // event: pg removes the client from the pool and the next request reconnects.
  pool.on('error', (error) => {
    fastify.log.error({ err: error }, 'Idle PostgreSQL client failed')
  })

  fastify.decorate('db', drizzle(pool, { schema }))
  fastify.decorate('pool', pool)
  fastify.addHook('onClose', async () => {
    await pool.end()
  })
}

export default fp(database, { name: 'database' })
