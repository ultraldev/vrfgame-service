import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { RankingRuntime } from '@/modules/ranking/runtime'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    rankingRuntime: RankingRuntime
  }
}

function ranking(fastify: FastifyInstance, _options: unknown) {
  const runtime = new RankingRuntime(fastify.db, fastify.redis, fastify.log)
  fastify.decorate('rankingRuntime', runtime)
  registerRuntime(fastify, runtime)
}

export default fp(ranking, { name: 'ranking' })
