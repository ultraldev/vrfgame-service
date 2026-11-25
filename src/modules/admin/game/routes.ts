import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { asc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { domainError } from '@/lib/domain-errors'
import { resourceFailures } from '@/lib/schemas'

import {
  AdminCurrencies,
  AdminCreateGame,
  AdminCreateGameAsset,
  AdminCreateGameProvider,
  AdminCurrency,
  AdminCurrencyParams,
  AdminCurrencyUpdate,
  AdminGame,
  AdminGameAsset,
  AdminGameAssetParams,
  AdminGameLimitParams,
  AdminGameList,
  AdminGameParams,
  AdminGameProvider,
  AdminGameProviderList,
  AdminGameProviderParams,
  AdminGameProvidersQuery,
  AdminGameRiskLimit,
  AdminGamesQuery,
  AdminUpdateGame,
  AdminUpdateGameAsset,
  AdminUpdateGameProvider,
  AdminUpsertGameLimit,
  CurrencyType,
} from './schema'
import {
  createAsset,
  createGame,
  createProvider,
  deleteAsset,
  deleteGame,
  deleteLimit,
  deleteProvider,
  getGame,
  listGames,
  listProviders,
  updateAsset,
  updateGame,
  updateProvider,
  upsertLimit,
} from './service'

const PREFIX = `${API_PREFIX}/admin/games`
const failures = resourceFailures

export function registerAdminGameRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: async () => {
      const currencies = await fastify.db.query.currency.findMany({
        orderBy: [asc(schema.currency.code)],
      })
      return {
        items: currencies.map((row) => ({
          bettingEnabled: row.bettingEnabled,
          code: row.code,
          decimals: row.decimals,
          enabled: row.enabled,
          locale: row.locale,
          symbol: row.symbol,
          type: CurrencyType.parse(row.type),
          walletEnabled: row.walletEnabled,
        })),
      }
    },
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCurrencies',
      response: { 200: AdminCurrencies, ...failures },
    },
    url: `${PREFIX}/currencies`,
  })

  app.route({
    handler: async (request) => {
      const code = request.params.currencyCode.toUpperCase()
      const [updated] = await fastify.db
        .update(schema.currency)
        .set(request.body)
        .where(eq(schema.currency.code, code))
        .returning()
      if (!updated) {
        throw domainError(404, 'Currency not found')
      }
      return {
        bettingEnabled: updated.bettingEnabled,
        code: updated.code,
        decimals: updated.decimals,
        enabled: updated.enabled,
        locale: updated.locale,
        symbol: updated.symbol,
        type: CurrencyType.parse(updated.type),
        walletEnabled: updated.walletEnabled,
      }
    },
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminCurrencyUpdate,
      operationId: 'adminUpdateCurrency',
      params: AdminCurrencyParams,
      response: { 200: AdminCurrency, ...failures },
    },
    url: `${PREFIX}/currencies/:currencyCode`,
  })

  app.route({
    handler: (request) => listProviders(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetGameProviders',
      querystring: AdminGameProvidersQuery,
      response: { 200: AdminGameProviderList, ...failures },
    },
    url: `${PREFIX}/providers`,
  })

  app.route({
    handler: async (request, reply) =>
      reply.code(201).send(await createProvider(fastify.db, request.body)),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateGameProvider,
      operationId: 'adminCreateGameProvider',
      response: { 201: AdminGameProvider, ...failures },
    },
    url: `${PREFIX}/providers`,
  })

  app.route({
    handler: (request) =>
      updateProvider(fastify.db, request.params.providerId, request.body),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateGameProvider,
      operationId: 'adminUpdateGameProvider',
      params: AdminGameProviderParams,
      response: { 200: AdminGameProvider, ...failures },
    },
    url: `${PREFIX}/providers/:providerId`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteProvider(fastify.db, request.params.providerId)
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteGameProvider',
      params: AdminGameProviderParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/providers/:providerId`,
  })

  app.route({
    handler: (request) => listGames(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetGames',
      querystring: AdminGamesQuery,
      response: { 200: AdminGameList, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: async (request, reply) =>
      reply.code(201).send(await createGame(fastify.db, request.body)),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateGame,
      operationId: 'adminCreateGame',
      response: { 201: AdminGame, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => getGame(fastify.db, request.params.gameId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetGame',
      params: AdminGameParams,
      response: { 200: AdminGame, ...failures },
    },
    url: `${PREFIX}/:gameId`,
  })

  app.route({
    handler: (request) =>
      updateGame(fastify.db, request.params.gameId, request.body),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateGame,
      operationId: 'adminUpdateGame',
      params: AdminGameParams,
      response: { 200: AdminGame, ...failures },
    },
    url: `${PREFIX}/:gameId`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteGame(fastify.db, request.params.gameId)
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteGame',
      params: AdminGameParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/:gameId`,
  })

  app.route({
    handler: async (request, reply) =>
      reply
        .code(201)
        .send(
          await createAsset(
            fastify.db,
            fastify.storage,
            request.params.gameId,
            request.body,
          ),
        ),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateGameAsset,
      operationId: 'adminCreateGameAsset',
      params: AdminGameParams,
      response: { 201: AdminGameAsset, ...failures },
    },
    url: `${PREFIX}/:gameId/assets`,
  })

  app.route({
    handler: (request) =>
      updateAsset(
        fastify.db,
        fastify.storage,
        request.params.gameId,
        request.params.assetId,
        request.body,
      ),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateGameAsset,
      operationId: 'adminUpdateGameAsset',
      params: AdminGameAssetParams,
      response: { 200: AdminGameAsset, ...failures },
    },
    url: `${PREFIX}/:gameId/assets/:assetId`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteAsset(
        fastify.db,
        request.params.gameId,
        request.params.assetId,
      )
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteGameAsset',
      params: AdminGameAssetParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/:gameId/assets/:assetId`,
  })

  app.route({
    handler: (request) =>
      upsertLimit(
        fastify.db,
        request.params.gameId,
        request.params.currencyCode,
        request.body,
      ),
    method: 'PUT',
    preHandler: adminOnly,
    schema: {
      body: AdminUpsertGameLimit,
      operationId: 'adminUpsertGameLimit',
      params: AdminGameLimitParams,
      response: { 200: AdminGameRiskLimit, ...failures },
    },
    url: `${PREFIX}/:gameId/limits/:currencyCode`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteLimit(
        fastify.db,
        request.params.gameId,
        request.params.currencyCode,
      )
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteGameLimit',
      params: AdminGameLimitParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/:gameId/limits/:currencyCode`,
  })
}
