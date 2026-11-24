import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'

import { API_PREFIX } from '@/lib/api'
import { authenticatedFailures } from '@/lib/schemas'

import { Board, Position, Query, RewardList, RewardQuery } from './schema'
import { mine, ranking, rewards } from './service'

const PREFIX = `${API_PREFIX}/rankings`
const failures = authenticatedFailures

function routes(fastify: FastifyInstance, _options: FastifyPluginOptions) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: (request) => ranking(fastify.db, request.query.period),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getRanking',
      querystring: Query,
      response: { 200: Board, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return mine(fastify.db, user.id, request.query.period)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getMyRanking',
      querystring: Query,
      response: { 200: Position, ...failures },
    },
    url: `${PREFIX}/position`,
  })
  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return rewards(fastify.db, user.id, request.query)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getMyRankingRewards',
      querystring: RewardQuery,
      response: { 200: RewardList, ...failures },
    },
    url: `${PREFIX}/rewards`,
  })
}

export default routes
