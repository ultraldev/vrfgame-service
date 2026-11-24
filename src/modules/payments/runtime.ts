import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

import { BackgroundJobs } from '@/lib/jobs'
import { redisLeaderLock } from '@/lib/leader'

import type { CryptoDepositService } from './crypto/deposit'
import type { CryptoWithdrawalService } from './crypto/withdrawal'
import type { FiatDepositService } from './fiat/deposit'
import type { FiatPayoutService } from './fiat/payout'

const DEPOSIT_TICK_MS = 30_000
const WITHDRAWAL_SUBMIT_MS = 10_000
const WITHDRAWAL_RECONCILE_MS = 60_000

/** One background loop: what to run, how often, and how to log its result. */
interface PaymentJob {
  intervalMs: number
  /** Count reported by the job; `0` means nothing happened and is not logged. */
  run: () => Promise<number>
  /** Matches `name`, so the leader key is derived instead of duplicated. */
  name: string
  /** Count key used in the log line, e.g. `{ expired: 3 }`. */
  counter: string
  message: string
}

interface PaymentRuntimeOptions {
  cryptoDeposit: CryptoDepositService
  cryptoWithdrawal: CryptoWithdrawalService
  fiatDeposit: FiatDepositService
  fiatPayout: FiatPayoutService
  logger: FastifyBaseLogger
  redis: Redis
}

export class PaymentRuntime {
  private readonly cryptoDeposit: CryptoDepositService
  private readonly cryptoWithdrawal: CryptoWithdrawalService
  private readonly fiatDeposit: FiatDepositService
  private readonly fiatPayout: FiatPayoutService
  private readonly jobs: BackgroundJobs
  private readonly logger: FastifyBaseLogger

  constructor(options: PaymentRuntimeOptions) {
    this.cryptoDeposit = options.cryptoDeposit
    this.cryptoWithdrawal = options.cryptoWithdrawal
    this.fiatDeposit = options.fiatDeposit
    this.fiatPayout = options.fiatPayout
    this.logger = options.logger
    this.jobs = new BackgroundJobs(
      redisLeaderLock(options.redis),
      options.logger,
      this.paymentJobs().map((job) => ({
        intervalMs: job.intervalMs,
        leaderKey: `payments:${job.name}:leader`,
        name: job.name,
        run: async (signal) => {
          if (signal.aborted) {
            return
          }
          const count = await job.run()
          if (count > 0) {
            this.logger.info({ [job.counter]: count }, job.message)
          }
        },
      })),
    )
  }

  /**
   * The eight payment loops, declared as data.
   *
   * Each one used to be its own private method consisting of "call the service,
   * log if the count is positive", so the class held eight near-identical
   * wrappers purely to vary the counter name and message.
   */
  private paymentJobs(): PaymentJob[] {
    return [
      {
        counter: 'expired',
        intervalMs: DEPOSIT_TICK_MS,
        message: 'Crypto deposits expired',
        name: 'crypto:deposit-expire',
        run: () => this.cryptoDeposit.expireDeposits(),
      },
      {
        counter: 'reconciled',
        intervalMs: DEPOSIT_TICK_MS,
        message: 'Crypto deposits reconciled',
        name: 'crypto:deposit-reconcile',
        run: () => this.cryptoDeposit.reconcileDeposits(),
      },
      {
        counter: 'submitted',
        intervalMs: WITHDRAWAL_SUBMIT_MS,
        message: 'Crypto withdrawals submitted',
        name: 'crypto:withdrawal-submit',
        run: () => this.cryptoWithdrawal.processPending(),
      },
      {
        counter: 'reconciled',
        intervalMs: WITHDRAWAL_RECONCILE_MS,
        message: 'Crypto withdrawals reconciled',
        name: 'crypto:withdrawal-reconcile',
        run: () => this.cryptoWithdrawal.reconcileWithdrawals(),
      },
      {
        counter: 'expired',
        intervalMs: DEPOSIT_TICK_MS,
        message: 'Fiat deposits expired',
        name: 'fiat:deposit-expire',
        run: () => this.fiatDeposit.expireDeposits(),
      },
      {
        counter: 'reconciled',
        intervalMs: DEPOSIT_TICK_MS,
        message: 'Fiat deposits reconciled',
        name: 'fiat:deposit-reconcile',
        run: () => this.fiatDeposit.reconcileDeposits(),
      },
      {
        counter: 'submitted',
        intervalMs: WITHDRAWAL_SUBMIT_MS,
        message: 'Fiat payouts submitted',
        name: 'fiat:payout-submit',
        run: () => this.fiatPayout.processPending(),
      },
      {
        counter: 'reconciled',
        intervalMs: WITHDRAWAL_RECONCILE_MS,
        message: 'Fiat payouts reconciled',
        name: 'fiat:payout-reconcile',
        run: () => this.fiatPayout.reconcilePayouts(),
      },
    ]
  }

  async start() {
    await this.jobs.start()
    this.logger.info(
      { instanceId: this.jobs.instanceId },
      'Payment runtime ready',
    )
  }

  async stop() {
    await this.jobs.stop()
  }

  getStatuses() {
    return this.jobs.getStatuses()
  }
}
