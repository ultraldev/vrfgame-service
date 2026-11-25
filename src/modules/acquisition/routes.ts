import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'

import { API_PREFIX } from '@/lib/api'
import { publicFailures } from '@/lib/schemas'

import { AcquisitionTouchInput, AcquisitionTouchResult } from './schema'
import { resolveAcquisitionTouch } from './service'
import { serializedAcquisitionCookie } from './util'

const PREFIX = `${API_PREFIX}/acquisition`
const failures = publicFailures

function routes(fastify: FastifyInstance, _options: FastifyPluginOptions) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: async (request, reply) => {
      const touch = await resolveAcquisitionTouch(
        fastify.db,
        request.headers.cookie,
        request.body,
      )
      reply.header(
        'set-cookie',
        serializedAcquisitionCookie(
          touch,
          fastify.config.NODE_ENV === 'production',
          fastify.config.AUTH_COOKIE_DOMAIN,
        ),
      )
      return { channelId: touch.channelId, ok: true as const }
    },
    method: 'POST',
    schema: {
      body: AcquisitionTouchInput,
      operationId: 'createAcquisitionTouch',
      response: { 200: AcquisitionTouchResult, ...failures },
    },
    url: `${PREFIX}/touches`,
  })
}

export default routes
