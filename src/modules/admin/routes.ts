import type { FastifyInstance, FastifyPluginOptions } from 'fastify'

import { registerAdminAcquisitionRoutes } from './acquisition'
import { registerAdminAcquisitionCohortRoutes } from './acquisition-cohort'
import { registerAdminAnalyticsRoutes } from './analytics'
import { registerAdminAuditHook, registerAdminAuditRoutes } from './audit'
import { registerAdminBattleRoutes } from './battle'
import { registerAdminCaseRoutes } from './case/routes'
import type { AdminModuleDeps } from './container'
import { registerAdminDashboardRoutes } from './dashboard'
import { registerAdminExposureRoutes } from './exposure'
import { registerAdminGameRoutes } from './game/routes'
import { registerAdminPaymentRoutes } from './payment/routes'
import { registerAdminRaffleRoutes } from './raffle'
import { registerAdminRiskRoutes } from './risk'
import { registerAdminUserRoutes } from './user-routes'
import { registerAdminWalletRoutes } from './wallet'

export function adminRoutes(deps: AdminModuleDeps) {
  return function routes(
    fastify: FastifyInstance,
    _options: FastifyPluginOptions,
  ) {
    registerAdminAuditHook(fastify)
    registerAdminUserRoutes(fastify)
    registerAdminDashboardRoutes(fastify)
    registerAdminAnalyticsRoutes(fastify)
    registerAdminWalletRoutes(fastify)
    registerAdminAcquisitionRoutes(fastify)
    registerAdminAcquisitionCohortRoutes(fastify)
    registerAdminRiskRoutes(fastify)
    registerAdminExposureRoutes(fastify)
    registerAdminAuditRoutes(fastify)
    registerAdminPaymentRoutes(fastify, deps)
    registerAdminGameRoutes(fastify)
    registerAdminCaseRoutes(fastify)
    registerAdminBattleRoutes(fastify)
    registerAdminRaffleRoutes(fastify)
  }
}
