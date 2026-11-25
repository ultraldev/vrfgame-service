import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { UploadRuntime } from '@/modules/uploads/runtime'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    uploadRuntime: UploadRuntime
  }
}

function uploads(fastify: FastifyInstance, _options: unknown) {
  const runtime = new UploadRuntime(
    fastify.db,
    fastify.redis,
    fastify.storage,
    fastify.log,
  )
  fastify.decorate('uploadRuntime', runtime)
  registerRuntime(fastify, runtime)
}

export default fp(uploads, { name: 'uploads' })
