import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { trustedCors } from '@/lib/cors'

function security(fastify: FastifyInstance, _options: unknown) {
  fastify.register(cors, trustedCors(fastify.config.TRUSTED_ORIGINS))
  fastify.register(helmet)
  fastify.register(rateLimit, {
    // The global error handler only publishes messages of errors that opt in,
    // and a 429's message is user-facing by design.
    errorResponseBuilder: (_request, context) =>
      Object.assign(
        new Error(`Rate limit exceeded, retry in ${context.after}`),
        { expose: true, statusCode: context.statusCode },
      ),
    global: true,
    max: 200,
    redis: fastify.config.NODE_ENV === 'test' ? undefined : fastify.redis,
    timeWindow: 60_000,
  })
}

export default fp(security, { name: 'security' })
