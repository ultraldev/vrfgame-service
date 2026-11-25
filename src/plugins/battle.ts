import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { BattleRuntime } from '@/modules/battle/runtime'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    battleRuntime: BattleRuntime
  }
}

function battle(fastify: FastifyInstance, _options: unknown) {
  const runtime = new BattleRuntime(
    fastify.db,
    fastify.redis,
    fastify.config,
    fastify.log,
  )
  fastify.decorate('battleRuntime', runtime)
  registerRuntime(fastify, runtime)
}

export default fp(battle, { name: 'battle' })
