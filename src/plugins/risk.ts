import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { RiskRuntime } from '@/modules/risk/runtime'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    riskRuntime: RiskRuntime
  }
}

function risk(fastify: FastifyInstance, _options: unknown) {
  const runtime = new RiskRuntime(fastify.db, fastify.redis, fastify.log)
  fastify.decorate('riskRuntime', runtime)
  registerRuntime(fastify, runtime)
}

export default fp(risk, { name: 'risk' })
