import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'

import { API_PREFIX } from '@/lib/api'
import { Failure, authenticatedFailures } from '@/lib/schemas'

import {
  GameHistoryList,
  GameHistoryQuery,
  GameStatistics,
  RecentBets,
  RecentBetsQuery,
} from './schema'
import { getGameStatistics, listGameHistory, listRecentBets } from './service'

const PREFIX = `${API_PREFIX}/games`
const failures = authenticatedFailures
const publicFailures = {
  400: Failure,
  500: Failure,
  503: Failure,
}

function routes(fastify: FastifyInstance, _options: FastifyPluginOptions) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return listGameHistory(fastify.db, user.id, request.query)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getGameHistory',
      querystring: GameHistoryQuery,
      response: { 200: GameHistoryList, ...failures },
    },
    url: `${PREFIX}/history`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return getGameStatistics(fastify.db, user.id)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getGameStatistics',
      response: { 200: GameStatistics, ...failures },
    },
    url: `${PREFIX}/statistics`,
  })

  app.route({
    handler: (request) => listRecentBets(fastify.db, request.query.limit),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getRecentBets',
      querystring: RecentBetsQuery,
      response: { 200: RecentBets, ...publicFailures },
    },
    url: `${PREFIX}/bets`,
  })
}

export default routes
