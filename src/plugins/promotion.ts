import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { PromotionRuntime } from '@/modules/promotion/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    promotionRuntime: PromotionRuntime
  }
}

function promotion(
  fastify: FastifyInstance,
  _options: unknown,
  done: (error?: Error) => void,
) {
  const runtime = new PromotionRuntime(fastify.db, fastify.redis, fastify.log)
  fastify.decorate('promotionRuntime', runtime)

  fastify.addHook('onReady', async () => {
    if (fastify.config.NODE_ENV !== 'test') {
      await runtime.start()
    }
  })
  fastify.addHook('onClose', async () => {
    await runtime.stop()
  })
  done()
}

export default fp(promotion, { name: 'promotion' })
