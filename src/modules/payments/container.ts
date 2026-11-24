import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import type { AppConfig } from '@/lib/config'
import type { WageringGateOptions } from '@/modules/risk/wagering'

import { CryptoDepositService } from './crypto/deposit'
import type { CryptoProvider } from './crypto/port'
import { CryptoWithdrawalService } from './crypto/withdrawal'
import { FiatDepositService } from './fiat/deposit'
import { FiatPayoutService } from './fiat/payout'
import type { FiatProvider } from './fiat/port'
import { createCryptoProviders, createFiatProviders } from './providers'
import type { ProviderRegistry } from './registry'
import { PaymentRuntime } from './runtime'
import { PaymentWebhookService } from './webhook'

export interface PaymentModuleDeps {
  config: AppConfig
  db: Db
  logger: FastifyBaseLogger
  redis: Redis
}

/** Everything the payment rail needs, grouped the way the rail is organised. */
export interface PaymentModule {
  crypto: CryptoRail
  fiat: FiatRail
  runtime: PaymentRuntime
  webhook: PaymentWebhookService
}

interface CryptoRail {
  deposit: CryptoDepositService
  providers: ProviderRegistry<CryptoProvider>
  withdrawal: CryptoWithdrawalService
}

interface FiatRail {
  deposit: FiatDepositService
  payout: FiatPayoutService
  providers: ProviderRegistry<FiatProvider>
}

function createCryptoRail(
  deps: PaymentModuleDeps,
  wagering: WageringGateOptions,
): CryptoRail {
  const providers = createCryptoProviders(deps.config)
  return {
    deposit: new CryptoDepositService({
      db: deps.db,
      providers,
      redis: deps.redis,
    }),
    providers,
    withdrawal: new CryptoWithdrawalService({
      db: deps.db,
      providers,
      redis: deps.redis,
      wagering,
    }),
  }
}

function createFiatRail(
  deps: PaymentModuleDeps,
  wagering: WageringGateOptions,
): FiatRail {
  const providers = createFiatProviders(deps.config)
  return {
    deposit: new FiatDepositService({
      db: deps.db,
      providers,
      redis: deps.redis,
    }),
    payout: new FiatPayoutService({
      db: deps.db,
      providers,
      redis: deps.redis,
      wagering,
    }),
    providers,
  }
}

/**
 * Assembles the payment module once.
 *
 * The wiring used to live inline in the Fastify plugin, next to the provider
 * credentials, the service constructors, the admin service, the webhook and the
 * runtime — five unrelated concerns in one function. Keeping the object graph
 * here means the plugin only adapts it to Fastify, and the graph can be built in
 * a test without an HTTP server.
 */
export function createPaymentModule(deps: PaymentModuleDeps): PaymentModule {
  const wagering: WageringGateOptions = {
    ratio: deps.config.WITHDRAW_WAGERING_RATIO,
    reportingCurrency: deps.config.WITHDRAW_WAGERING_REPORTING_CURRENCY,
  }
  const crypto = createCryptoRail(deps, wagering)
  const fiat = createFiatRail(deps, wagering)
  const webhook = new PaymentWebhookService({
    cryptoDeposit: crypto.deposit,
    cryptoProviders: crypto.providers,
    cryptoWithdrawal: crypto.withdrawal,
    db: deps.db,
    fiatDeposit: fiat.deposit,
    fiatPayout: fiat.payout,
    fiatProviders: fiat.providers,
    redis: deps.redis,
  })
  const runtime = new PaymentRuntime({
    cryptoDeposit: crypto.deposit,
    cryptoWithdrawal: crypto.withdrawal,
    fiatDeposit: fiat.deposit,
    fiatPayout: fiat.payout,
    logger: deps.logger,
    redis: deps.redis,
  })
  return { crypto, fiat, runtime, webhook }
}
