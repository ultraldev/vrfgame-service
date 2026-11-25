import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import { createPaymentModule } from '@/modules/payments/container'
import type { PaymentModule } from '@/modules/payments/container'
import type { CryptoDepositService } from '@/modules/payments/crypto/deposit'
import type { CryptoWithdrawalService } from '@/modules/payments/crypto/withdrawal'
import type { FiatDepositService } from '@/modules/payments/fiat/deposit'
import type { FiatPayoutService } from '@/modules/payments/fiat/payout'
import type { PaymentWebhookService } from '@/modules/payments/webhook'
import { registerRuntime } from '@/plugins/runtime'

declare module 'fastify' {
  interface FastifyInstance {
    cryptoDeposit: CryptoDepositService
    cryptoWithdrawal: CryptoWithdrawalService
    fiatDeposit: FiatDepositService
    fiatPayout: FiatPayoutService
    payments: PaymentModule
    paymentWebhook: PaymentWebhookService
  }
}

/**
 * Adapts the payment module to Fastify.
 *
 * The plugin used to build the whole object graph inline: provider credentials,
 * four services, the admin service, the webhook and the runtime, all in one
 * function. That graph now lives in `container.ts`; this file only exposes the
 * handles routes need and starts the background runtime.
 */
function payments(fastify: FastifyInstance, _options: unknown) {
  const module = createPaymentModule({
    config: fastify.config,
    db: fastify.db,
    logger: fastify.log,
    redis: fastify.redis,
  })

  fastify.decorate('payments', module)
  fastify.decorate('cryptoDeposit', module.crypto.deposit)
  fastify.decorate('cryptoWithdrawal', module.crypto.withdrawal)
  fastify.decorate('fiatDeposit', module.fiat.deposit)
  fastify.decorate('fiatPayout', module.fiat.payout)
  fastify.decorate('paymentWebhook', module.webhook)

  registerRuntime(fastify, module.runtime)
}

export default fp(payments, { name: 'payments' })
