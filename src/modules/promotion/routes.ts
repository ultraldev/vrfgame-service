import { httpErrors } from '@fastify/sensible'
import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'

import { API_PREFIX } from '@/lib/api'
import { Failure } from '@/lib/schemas'
import { getWageringLadder, claimWageringBonus } from '@/modules/bonus/service'

import {
  ClaimPromotionInput,
  PromotionClaimParams as promotionClaimParams,
  ClaimPromotionResult,
  PromotionList,
} from './schema'
import {
  claimNewUserDepositBonus,
  getNewUserCashback,
  getNewUserDepositBonus,
  getNewUserLeaderboardBonus,
} from './service'
import { NEW_USER_DEPOSIT_PROMOTION_CODE } from './util'

const PREFIX = `${API_PREFIX}/promotions`
const failures = {
  400: Failure,
  401: Failure,
  403: Failure,
  404: Failure,
  409: Failure,
  500: Failure,
  503: Failure,
}

function routes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
  done: (error?: Error) => void,
) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    handler: async (request) => ({
      items: await Promise.all([
        getNewUserDepositBonus(fastify.db, fastify.redis, request.user?.id),
        getNewUserCashback(fastify.db, request.user?.id),
        getNewUserLeaderboardBonus(fastify.db, request.user?.id),
        getWageringLadder(fastify.db, request.user?.id),
      ]),
    }),
    method: 'GET',
    preHandler: fastify.auth.optional,
    schema: {
      operationId: 'listPromotions',
      response: { 200: PromotionList, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      if (request.params.promotionCode === NEW_USER_DEPOSIT_PROMOTION_CODE) {
        return claimNewUserDepositBonus(fastify.db, fastify.redis, user.id)
      }
      if (request.params.promotionCode === 'wagering-bonus') {
        if (request.body?.tier === undefined) {
          throw httpErrors.badRequest('Wagering bonus tier is required')
        }
        return claimWageringBonus(
          fastify.db,
          fastify.redis,
          user.id,
          request.body?.currency ?? 'USDT',
          request.body.tier,
        )
      }
      throw httpErrors.notFound('Promotion not found')
    },
    method: 'POST',
    preHandler: fastify.auth.required,
    schema: {
      body: ClaimPromotionInput,
      operationId: 'claimPromotion',
      params: promotionClaimParams,
      response: { 200: ClaimPromotionResult, ...failures },
    },
    url: `${PREFIX}/:promotionCode/claims`,
  })
  done()
}

export default routes
