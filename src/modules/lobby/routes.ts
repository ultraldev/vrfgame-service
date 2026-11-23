import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'

import { API_PREFIX } from '@/lib/api'
import { publicFailures } from '@/lib/schemas'

import { Crates, Games, Lobby, Query, Raffles } from './schema'
import { listCrates, listGames, listRaffle, lobby } from './service'

const PREFIX = `${API_PREFIX}/lobby`
const failures = publicFailures

function routes(fastify: FastifyInstance, _options: FastifyPluginOptions) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: (request) => lobby(fastify.db, request.query.currency),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getLobby',
      querystring: Query,
      response: { 200: Lobby, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: () => listGames(fastify.db),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getLobbyGames',
      response: { 200: Games, ...failures },
    },
    url: `${PREFIX}/games`,
  })

  app.route({
    handler: () => listRaffle(fastify.db),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getLobbyRaffles',
      response: { 200: Raffles, ...failures },
    },
    url: `${PREFIX}/raffles`,
  })

  app.route({
    handler: (request) => listCrates(fastify.db, request.query.currency),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getLobbyCases',
      querystring: Query,
      response: { 200: Crates, ...failures },
    },
    url: `${PREFIX}/cases`,
  })
}

export default routes
