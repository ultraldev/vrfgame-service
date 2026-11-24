import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'

import { API_PREFIX } from '@/lib/api'
import { authenticatedFailures } from '@/lib/schemas'
import { getWageringSummary } from '@/modules/risk/wagering'
import { balance, balances, transactions } from '@/modules/wallet/service'

import {
  Item,
  List,
  CurrencyParams,
  Transactions,
  TransactionsQuery,
  Wagering,
  WageringQuery,
} from './schema'

const PREFIX = `${API_PREFIX}/wallet`
const failures = authenticatedFailures

function routes(fastify: FastifyInstance, _options: FastifyPluginOptions) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return balance(fastify.db, user.id, request.params.currency)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getWalletBalance',
      params: CurrencyParams,
      response: { 200: Item, ...failures },
    },
    url: `${PREFIX}/balances/:currency`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return balances(fastify.db, user.id)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getWalletBalances',
      response: { 200: List, ...failures },
    },
    url: `${PREFIX}/balances`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return getWageringSummary(fastify.db, user.id, request.query.currency, {
        ratio: fastify.config.WITHDRAW_WAGERING_RATIO,
        reportingCurrency: fastify.config.WITHDRAW_WAGERING_REPORTING_CURRENCY,
      })
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getWalletWagering',
      querystring: WageringQuery,
      response: { 200: Wagering, ...failures },
    },
    url: `${PREFIX}/wagering`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return transactions(fastify.db, user.id, request.query)
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getWalletTransactions',
      querystring: TransactionsQuery,
      response: { 200: Transactions, ...failures },
    },
    url: `${PREFIX}/transactions`,
  })
}

export default routes
