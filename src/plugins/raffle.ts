import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { RaffleRuntime } from '@/modules/raffle/runtime'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    raffle: RaffleRuntime
  }
}

function raffle(fastify: FastifyInstance, _options: unknown) {
  const runtime = new RaffleRuntime(
    fastify.db,
    fastify.redis,
    fastify.config,
    fastify.log,
  )
  fastify.decorate('raffle', runtime)
  registerRuntime(fastify, runtime)
}

export default fp(raffle, { name: 'raffle' })
