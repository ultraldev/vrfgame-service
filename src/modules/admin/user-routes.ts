import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { fromNodeHeaders } from 'better-auth/node'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import { API_PREFIX } from '@/lib/api'
import { resourceFailures } from '@/lib/schemas'
import {
  RiskExclusionList,
  RiskLimitList,
  UpdateLimits,
  UserRiskLimits,
} from '@/modules/risk/schema'
import { Wagering } from '@/modules/wallet/schema'

import { AdminRiskEvent } from './risk'
import {
  AdminOperatorAccountCreateInput,
  AdminUser,
  AdminUserBets,
  AdminUserBetsQuery,
  AdminUserList,
  AdminUserListQuery,
  AdminUserParams,
  AdminUserUpdateInput,
  AdminUserWallets,
  AdminWageringQuery,
} from './user-schema'
import {
  createAdminOperatorUser,
  getAdminUser,
  getAdminUserLimits,
  getAdminUserWagering,
  listAdminUserBets,
  listAdminUserExclusions,
  listAdminUserRiskEvents,
  listAdminUsers,
  listAdminUserWallets,
  updateAdminUser,
  updateAdminUserLimits,
} from './users'

const PREFIX = `${API_PREFIX}/admin/users`
const failures = resourceFailures
const AdminUserRiskEvents = z.object({ items: z.array(AdminRiskEvent) })

export function registerAdminUserRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: async (request, reply) =>
      reply
        .code(201)
        .send(
          await createAdminOperatorUser(
            fastify.db,
            fastify.auth.instance,
            fromNodeHeaders(request.headers),
            request.body,
          ),
        ),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminOperatorAccountCreateInput,
      operationId: 'adminCreateUser',
      response: { 201: AdminUser, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => listAdminUsers(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUsers',
      querystring: AdminUserListQuery,
      response: { 200: AdminUserList, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => getAdminUser(fastify.db, request.params.userId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUser',
      params: AdminUserParams,
      response: { 200: AdminUser, ...failures },
    },
    url: `${PREFIX}/:userId`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return updateAdminUser(
        fastify.db,
        request.params.userId,
        user.id,
        request.body,
      )
    },
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUserUpdateInput,
      operationId: 'adminUpdateUser',
      params: AdminUserParams,
      response: { 200: AdminUser, ...failures },
    },
    url: `${PREFIX}/:userId`,
  })

  app.route({
    handler: (request) =>
      listAdminUserWallets(fastify.db, request.params.userId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUserWallets',
      params: AdminUserParams,
      response: { 200: AdminUserWallets, ...failures },
    },
    url: `${PREFIX}/:userId/wallets`,
  })

  app.route({
    handler: (request) =>
      listAdminUserBets(fastify.db, request.params.userId, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUserBets',
      params: AdminUserParams,
      querystring: AdminUserBetsQuery,
      response: { 200: AdminUserBets, ...failures },
    },
    url: `${PREFIX}/:userId/bets`,
  })

  app.route({
    handler: (request) =>
      listAdminUserRiskEvents(fastify.db, request.params.userId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUserRiskEvents',
      params: AdminUserParams,
      response: { 200: AdminUserRiskEvents, ...failures },
    },
    url: `${PREFIX}/:userId/risk/events`,
  })

  app.route({
    handler: (request) =>
      listAdminUserExclusions(fastify.db, request.params.userId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUserExclusions',
      params: AdminUserParams,
      response: { 200: RiskExclusionList, ...failures },
    },
    url: `${PREFIX}/:userId/risk/exclusions`,
  })

  app.route({
    handler: (request) =>
      getAdminUserWagering(
        fastify.db,
        request.params.userId,
        request.query.currency,
      ),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUserWagering',
      params: AdminUserParams,
      querystring: AdminWageringQuery,
      response: { 200: Wagering, ...failures },
    },
    url: `${PREFIX}/:userId/wagering`,
  })

  app.route({
    handler: (request) => getAdminUserLimits(fastify.db, request.params.userId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUserLimits',
      params: AdminUserParams,
      response: { 200: RiskLimitList, ...failures },
    },
    url: `${PREFIX}/:userId/limits`,
  })

  app.route({
    handler: (request) =>
      updateAdminUserLimits(fastify.db, request.params.userId, request.body),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: UpdateLimits,
      operationId: 'adminUpdateUserLimits',
      params: AdminUserParams,
      response: { 200: UserRiskLimits, ...failures },
    },
    url: `${PREFIX}/:userId/limits`,
  })
}
