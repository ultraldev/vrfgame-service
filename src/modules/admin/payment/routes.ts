import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import { API_PREFIX } from '@/lib/api'
import { resourceFailures } from '@/lib/schemas'

import type { AdminModuleDeps } from '../container'
import {
  approveCryptoWithdrawal,
  approvePayout,
  listCryptoWithdrawals,
  listPayouts,
  rejectCryptoWithdrawal,
  rejectPayout,
} from '../service'
import {
  createCryptoRoute,
  deleteCryptoRoute,
  getCryptoRoute,
  listCryptoRoutes,
  updateCryptoRoute,
} from './crypto-routes'
import {
  createFiatRoute,
  deleteFiatRoute,
  getFiatRoute,
  listFiatRoutes,
  updateFiatRoute,
} from './fiat-routes'
import {
  listPaymentProviders,
  paymentProviderRecord,
  updatePaymentProvider,
} from './provider-settings'
import {
  cryptoFeeSummary,
  listCryptoDeposits,
  listFiatOrders,
  listWebhookEvents,
} from './queries'
import {
  AdminCryptoDepositList,
  AdminCryptoFeeSummaryList,
  AdminCryptoRoute,
  AdminCryptoRouteList,
  AdminCryptoRoutesQuery,
  AdminCryptoWithdrawalList,
  AdminCryptoWithdrawalQuery,
  AdminFiatOrderList,
  AdminFiatRoute,
  AdminFiatRouteList,
  AdminFiatRoutesQuery,
  AdminPaymentProvider,
  AdminPaymentProviderList,
  AdminPaymentProvidersQuery,
  AdminPaymentProviderUpdate,
  AdminPaymentProviderParams,
  AdminPaymentWebhookList,
  AdminPaymentWebhookQuery,
  AdminPayoutList,
  AdminPayoutQuery,
  AdminReviewDecision,
  AdminReviewResult,
  AdminWithdrawalParams,
  AdminCashQuery,
  AdminCreateCryptoRoute,
  AdminCreateFiatRoute,
  AdminUpdateCryptoRoute,
  AdminUpdateFiatRoute,
  AdminCryptoRouteParams,
  AdminFiatRouteParams,
  CryptoRouteStatus,
  FiatOrderStatus,
} from './schema'

const PREFIX = `${API_PREFIX}/admin/payment`
const CRYPTO_PREFIX = `${API_PREFIX}/admin/crypto`
const FIAT_PREFIX = `${API_PREFIX}/admin/fiat`
const failures = resourceFailures

export function registerAdminPaymentRoutes(
  fastify: FastifyInstance,
  deps: AdminModuleDeps,
) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])
  const reviewDeps = {
    cryptoWithdrawal: deps.payments.crypto.withdrawal,
    fiatPayout: deps.payments.fiat.payout,
  }

  app.route({
    handler: (request) =>
      listPaymentProviders(fastify.db, deps.payments, request.query.rail),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetPaymentProviders',
      querystring: AdminPaymentProvidersQuery,
      response: { 200: AdminPaymentProviderList, ...failures },
    },
    url: `${PREFIX}/providers`,
  })

  app.route({
    handler: async (request) => {
      const updated = await updatePaymentProvider(
        fastify.db,
        request.params.providerId,
        request.body,
      )
      return paymentProviderRecord(updated, deps.payments)
    },
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminPaymentProviderUpdate,
      operationId: 'adminUpdatePaymentProvider',
      params: AdminPaymentProviderParams,
      response: { 200: AdminPaymentProvider, ...failures },
    },
    url: `${PREFIX}/providers/:providerId`,
  })

  app.route({
    handler: (request) => listCryptoRoutes(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCryptoRoutes',
      querystring: AdminCryptoRoutesQuery,
      response: { 200: AdminCryptoRouteList, ...failures },
    },
    url: `${CRYPTO_PREFIX}/routes`,
  })

  app.route({
    handler: async (request, reply) =>
      reply.code(201).send(await createCryptoRoute(fastify.db, request.body)),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateCryptoRoute,
      operationId: 'adminCreateCryptoRoute',
      response: { 201: AdminCryptoRoute, ...failures },
    },
    url: `${CRYPTO_PREFIX}/routes`,
  })

  app.route({
    handler: (request) => getCryptoRoute(fastify.db, request.params.routeId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCryptoRoute',
      params: AdminCryptoRouteParams,
      response: { 200: AdminCryptoRoute, ...failures },
    },
    url: `${CRYPTO_PREFIX}/routes/:routeId`,
  })

  app.route({
    handler: (request) =>
      updateCryptoRoute(fastify.db, request.params.routeId, request.body),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateCryptoRoute,
      operationId: 'adminUpdateCryptoRoute',
      params: AdminCryptoRouteParams,
      response: { 200: AdminCryptoRoute, ...failures },
    },
    url: `${CRYPTO_PREFIX}/routes/:routeId`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteCryptoRoute(fastify.db, request.params.routeId)
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteCryptoRoute',
      params: AdminCryptoRouteParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${CRYPTO_PREFIX}/routes/:routeId`,
  })

  app.route({
    handler: (request) => listFiatRoutes(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetFiatRoutes',
      querystring: AdminFiatRoutesQuery,
      response: { 200: AdminFiatRouteList, ...failures },
    },
    url: `${FIAT_PREFIX}/routes`,
  })

  app.route({
    handler: async (request, reply) =>
      reply.code(201).send(await createFiatRoute(fastify.db, request.body)),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateFiatRoute,
      operationId: 'adminCreateFiatRoute',
      response: { 201: AdminFiatRoute, ...failures },
    },
    url: `${FIAT_PREFIX}/routes`,
  })

  app.route({
    handler: (request) => getFiatRoute(fastify.db, request.params.routeId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetFiatRoute',
      params: AdminFiatRouteParams,
      response: { 200: AdminFiatRoute, ...failures },
    },
    url: `${FIAT_PREFIX}/routes/:routeId`,
  })

  app.route({
    handler: (request) =>
      updateFiatRoute(fastify.db, request.params.routeId, request.body),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateFiatRoute,
      operationId: 'adminUpdateFiatRoute',
      params: AdminFiatRouteParams,
      response: { 200: AdminFiatRoute, ...failures },
    },
    url: `${FIAT_PREFIX}/routes/:routeId`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteFiatRoute(fastify.db, request.params.routeId)
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteFiatRoute',
      params: AdminFiatRouteParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${FIAT_PREFIX}/routes/:routeId`,
  })

  app.route({
    handler: (request) => listCryptoDeposits(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCryptoDeposits',
      querystring: AdminCashQuery.extend({
        status: CryptoRouteStatus.optional(),
      }),
      response: { 200: AdminCryptoDepositList, ...failures },
    },
    url: `${CRYPTO_PREFIX}/deposits`,
  })

  app.route({
    handler: (request) => listFiatOrders(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetFiatOrders',
      querystring: AdminCashQuery.extend({
        status: FiatOrderStatus.optional(),
      }),
      response: { 200: AdminFiatOrderList, ...failures },
    },
    url: `${FIAT_PREFIX}/orders`,
  })

  app.route({
    handler: (request) => cryptoFeeSummary(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCryptoFeeSummary',
      querystring: AdminCashQuery,
      response: { 200: AdminCryptoFeeSummaryList, ...failures },
    },
    url: `${CRYPTO_PREFIX}/fees`,
  })

  app.route({
    handler: (request) => listWebhookEvents(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetPaymentWebhooks',
      querystring: AdminPaymentWebhookQuery,
      response: { 200: AdminPaymentWebhookList, ...failures },
    },
    url: `${PREFIX}/webhooks`,
  })

  app.route({
    handler: (request) =>
      listPayouts(fastify.db, request.query.status, request.query.limit),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetPayouts',
      querystring: AdminPayoutQuery,
      response: { 200: AdminPayoutList, ...failures },
    },
    url: `${FIAT_PREFIX}/payouts`,
  })

  app.route({
    handler: (request) => approvePayout(reviewDeps, request.params.orderId),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminApprovePayout',
      params: z.object({ orderId: z.string().trim().min(1).max(256) }),
      response: { 200: AdminReviewResult, ...failures },
    },
    url: `${FIAT_PREFIX}/payouts/:orderId/approvals`,
  })

  app.route({
    handler: (request) =>
      rejectPayout(reviewDeps, request.params.orderId, request.body?.reason),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminReviewDecision,
      operationId: 'adminRejectPayout',
      params: z.object({ orderId: z.string().trim().min(1).max(256) }),
      response: { 200: AdminReviewResult, ...failures },
    },
    url: `${FIAT_PREFIX}/payouts/:orderId/rejections`,
  })

  app.route({
    handler: (request) =>
      listCryptoWithdrawals(
        fastify.db,
        request.query.status,
        request.query.limit,
      ),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCryptoWithdrawals',
      querystring: AdminCryptoWithdrawalQuery,
      response: { 200: AdminCryptoWithdrawalList, ...failures },
    },
    url: `${CRYPTO_PREFIX}/withdrawals`,
  })

  app.route({
    handler: (request) =>
      approveCryptoWithdrawal(reviewDeps, request.params.withdrawalId),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminApproveCryptoWithdrawal',
      params: AdminWithdrawalParams,
      response: { 200: AdminReviewResult, ...failures },
    },
    url: `${CRYPTO_PREFIX}/withdrawals/:withdrawalId/approvals`,
  })

  app.route({
    handler: (request) =>
      rejectCryptoWithdrawal(
        reviewDeps,
        request.params.withdrawalId,
        request.body?.reason,
      ),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminReviewDecision,
      operationId: 'adminRejectCryptoWithdrawal',
      params: AdminWithdrawalParams,
      response: { 200: AdminReviewResult, ...failures },
    },
    url: `${CRYPTO_PREFIX}/withdrawals/:withdrawalId/rejections`,
  })
}
