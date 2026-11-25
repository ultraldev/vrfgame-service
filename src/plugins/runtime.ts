import type { FastifyInstance } from 'fastify'

/**
 * Background runtime lifecycle.
 *
 * Every runtime plugin (battle, crash, payments, promotion, raffle, ranking)
 * repeated the same three steps: decorate the instance, start the runtime once
 * the app is ready unless we are under test, and stop it on close. Keeping the
 * rule in one place means a new runtime cannot forget the `NODE_ENV !== 'test'`
 * guard and start background jobs inside unit tests.
 */
export interface AppRuntime {
  start: () => Promise<void>
  stop: () => Promise<void>
}

export function registerRuntime(fastify: FastifyInstance, runtime: AppRuntime) {
  fastify.addHook('onReady', async () => {
    if (fastify.config.NODE_ENV !== 'test') {
      await runtime.start()
    }
  })
  fastify.addHook('onClose', async () => {
    await runtime.stop()
  })
}
