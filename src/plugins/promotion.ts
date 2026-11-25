import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { PromotionRuntime } from '@/modules/promotion/runtime'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    promotionRuntime: PromotionRuntime
  }
}

function promotion(fastify: FastifyInstance, _options: unknown) {
  const runtime = new PromotionRuntime(fastify.db, fastify.redis, fastify.log)
  fastify.decorate('promotionRuntime', runtime)
  registerRuntime(fastify, runtime)
}

export default fp(promotion, { name: 'promotion' })
