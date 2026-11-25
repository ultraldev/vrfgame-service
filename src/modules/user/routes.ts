import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { fromNodeHeaders } from 'better-auth/node'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'
import * as z from 'zod'

import { API_PREFIX } from '@/lib/api'
import { badRequest, forbidden, unauthorized } from '@/lib/domain-errors'
import { errorMessage, errorStatusCode } from '@/lib/errors'
import { resourceFailures } from '@/lib/schemas'

import {
  ChangeUserPasswordInput,
  UpdateUserAvatarInput,
  UpdateUserPreferencesInput,
  UserAvatar,
  UserPreferences,
} from './schema'
import {
  getUserPreferences,
  updateUserAvatar,
  updateUserPreferences,
} from './service'

const PREFIX = `${API_PREFIX}/users`
const failures = resourceFailures

function routes(fastify: FastifyInstance, _options: FastifyPluginOptions) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return getUserPreferences(fastify.db, user.id)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getUserPreferences',
      response: { 200: UserPreferences, ...failures },
    },
    url: `${PREFIX}/preferences`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return updateUserPreferences(fastify.db, user.id, request.body)
    },
    method: 'PATCH',
    preHandler: fastify.auth.required,
    schema: {
      body: UpdateUserPreferencesInput,
      operationId: 'updateUserPreferences',
      response: { 200: UserPreferences, ...failures },
    },
    url: `${PREFIX}/preferences`,
  })

  app.route({
    handler: async (request, reply) => {
      fastify.auth.session(request)
      try {
        await fastify.auth.api.setPassword({
          body: { newPassword: request.body.newPassword },
          headers: fromNodeHeaders(request.headers),
        })
      } catch (error) {
        const statusCode = errorStatusCode(error)
        if (statusCode === 400) {
          throw badRequest(errorMessage(error))
        }
        if (statusCode === 401) {
          throw unauthorized('Authentication required')
        }
        if (statusCode === 403) {
          throw forbidden('Insufficient permissions')
        }
        throw error
      }
      return reply.code(204).send()
    },
    method: 'POST',
    preHandler: fastify.auth.required,
    schema: {
      body: ChangeUserPasswordInput,
      operationId: 'createUserPasswordRotation',
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/password/rotations`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return updateUserAvatar(
        fastify.db,
        fastify.storage,
        user.id,
        request.body.uploadId,
      )
    },
    method: 'PUT',
    preHandler: fastify.auth.required,
    schema: {
      body: UpdateUserAvatarInput,
      operationId: 'updateUserAvatar',
      response: { 200: UserAvatar, ...failures },
    },
    url: `${PREFIX}/avatar`,
  })
}

export default routes
