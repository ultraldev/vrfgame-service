import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { CrashRuntime } from '@/modules/game/crash/runtime'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    crash: CrashRuntime
  }
}

function crash(fastify: FastifyInstance, _options: unknown) {
  const runtime = new CrashRuntime(
    fastify.db,
    fastify.redis,
    fastify.config,
    fastify.log,
  )
  fastify.decorate('crash', runtime)
  registerRuntime(fastify, runtime)
}

export default fp(crash, { name: 'crash' })
