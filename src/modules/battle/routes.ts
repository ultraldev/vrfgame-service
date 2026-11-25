import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'
import * as z from 'zod'

import { API_PREFIX } from '@/lib/api'
import { Failure, resourceFailures } from '@/lib/schemas'

import { publishBattleChanged, publishBattleLobbyChanged } from './realtime'
import {
  BattleBotInput,
  BattleHeaders,
  BattleIdParams,
  BattleList,
  BattleListQuery,
  BattleSettings,
  BattleSnapshot,
  BattleTransitionInput,
  BattleVerification,
  BattleViewQuery,
  CreateBattleInput,
  JoinBattleInput,
  MoveBattleSeatInput,
} from './schema'
import {
  addBattleBot,
  cancelBattle,
  clearBattleBots,
  createBattle,
  fillBattleBots,
  getBattle,
  getBattleSettings,
  joinBattle,
  leaveBattle,
  listBattles,
  moveBattleSeat,
  removeBattleBot,
  startBattle,
  verifyBattle,
} from './service'

const PREFIX = `${API_PREFIX}/battles`
const failures = resourceFailures
const publicFailures = {
  400: Failure,
  404: Failure,
  500: Failure,
  503: Failure,
}

async function publishBattleMutation(
  fastify: FastifyInstance,
  battleId: string,
) {
  await publishBattleChanged(
    fastify.redis,
    fastify.db,
    fastify.config,
    fastify.log,
    battleId,
  )
  await publishBattleLobbyChanged(fastify.redis, fastify.log)
}

function routes(fastify: FastifyInstance, _options: FastifyPluginOptions) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: (request) =>
      listBattles(fastify.db, request.user?.id, request.query),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getBattles',
      querystring: BattleListQuery,
      response: { 200: BattleList, ...publicFailures },
    },
    url: PREFIX,
  })

  app.route({
    handler: () => getBattleSettings(fastify.db),
    method: 'GET',
    schema: {
      operationId: 'getBattleSettings',
      response: { 200: BattleSettings, ...publicFailures },
    },
    url: `${PREFIX}/settings`,
  })

  app.route({
    handler: async (request, reply) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await createBattle(
        fastify.db,
        fastify.config,
        user.id,
        request.body,
        request.headers['idempotency-key'],
      )
      await publishBattleMutation(fastify, snapshot.id)
      return reply.code(201).send(snapshot)
    },
    method: 'POST',
    preHandler: fastify.auth.required,
    schema: {
      body: CreateBattleInput,
      headers: BattleHeaders,
      operationId: 'createBattle',
      response: { 201: BattleSnapshot, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) =>
      getBattle(
        fastify.db,
        fastify.config,
        request.params.battleId,
        request.user?.id,
        request.query.inviteToken,
      ),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'getBattle',
      params: BattleIdParams,
      querystring: BattleViewQuery,
      response: { 200: BattleSnapshot, ...publicFailures },
    },
    url: `${PREFIX}/:battleId`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await joinBattle(
        fastify.db,
        fastify.config,
        user.id,
        request.params.battleId,
        request.body,
      )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'PUT',
    preHandler: fastify.auth.required,
    schema: {
      body: JoinBattleInput,
      operationId: 'joinBattle',
      params: BattleIdParams,
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId/players/me`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await leaveBattle(
        fastify.db,
        fastify.config,
        user.id,
        request.params.battleId,
      )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'DELETE',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'leaveBattle',
      params: BattleIdParams,
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId/players/me`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await moveBattleSeat(
        fastify.db,
        fastify.config,
        user.id,
        request.params.battleId,
        request.body.seat,
      )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'PATCH',
    preHandler: fastify.auth.required,
    schema: {
      body: MoveBattleSeatInput,
      operationId: 'moveBattleSeat',
      params: BattleIdParams,
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId/players/me`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await addBattleBot(
        fastify.db,
        fastify.config,
        user.id,
        request.params.battleId,
        request.body.seat,
      )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'POST',
    preHandler: fastify.auth.required,
    schema: {
      body: BattleBotInput,
      operationId: 'addBattleBot',
      params: BattleIdParams,
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId/bots`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await clearBattleBots(
        fastify.db,
        fastify.config,
        user.id,
        request.params.battleId,
      )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'DELETE',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'clearBattleBots',
      params: BattleIdParams,
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId/bots`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await fillBattleBots(
        fastify.db,
        fastify.config,
        user.id,
        request.params.battleId,
      )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'PUT',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'fillBattleBots',
      params: BattleIdParams,
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId/bots`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot = await removeBattleBot(
        fastify.db,
        fastify.config,
        user.id,
        request.params.battleId,
        Number(request.params.seat),
      )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'DELETE',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'removeBattleBot',
      params: BattleIdParams.extend({
        seat: z.coerce.number().int().nonnegative(),
      }),
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId/bots/:seat`,
  })

  app.route({
    handler: async (request) => {
      const { user } = fastify.auth.session(request)
      const snapshot =
        request.body.status === 'locked'
          ? await startBattle(
              fastify.db,
              fastify.config,
              user.id,
              request.params.battleId,
            )
          : await cancelBattle(
              fastify.db,
              fastify.config,
              user.id,
              request.params.battleId,
            )
      await publishBattleMutation(fastify, snapshot.id)
      return snapshot
    },
    method: 'PATCH',
    preHandler: fastify.auth.required,
    schema: {
      body: BattleTransitionInput,
      operationId: 'transitionBattle',
      params: BattleIdParams,
      response: { 200: BattleSnapshot, ...failures },
    },
    url: `${PREFIX}/:battleId`,
  })

  app.route({
    handler: (request) =>
      verifyBattle(fastify.db, fastify.config, request.params.battleId),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'verifyBattle',
      params: BattleIdParams,
      response: { 200: BattleVerification, ...publicFailures },
    },
    url: `${PREFIX}/:battleId/verification`,
  })
}

export default routes
