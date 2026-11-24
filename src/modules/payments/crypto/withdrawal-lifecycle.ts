import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { badRequest, notFound } from '@/lib/domain-errors'
import { errorMessage } from '@/lib/errors'
import type { WageringGateOptions } from '@/modules/risk/wagering'
import {
  settleLockInTransaction,
  unlockInTransaction,
} from '@/modules/wallet/ledger'
import { publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { failureClassOf } from '../port'
import type { WithdrawalEvent } from '../port'
import { findProviderById } from '../registry'
import type { CryptoProviders } from '../registry'
import { isTerminalPaymentStatus, transitionSources } from '../state'
import type { CryptoProvider } from './port'
import { assertWithdrawalEventMatches } from './withdrawal-helpers'
import type { CryptoWithdrawalRow } from './withdrawal-helpers'

const STALE_SUBMIT_MS = 2 * 60 * 1000
const MAX_SUBMIT_ATTEMPTS = 5
const PENDING_APPROVAL_GRACE_MS = 24 * 60 * 60 * 1000
const RECONCILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const RECONCILE_STATUSES = [
  'submit_unconfirmed',
  'processing',
  'pending_approval',
] as const

export interface CryptoWithdrawalServiceOptions {
  db: Db
  providers: CryptoProviders
  redis: Pick<Redis, 'publish'>
  wagering: WageringGateOptions
}

export class CryptoWithdrawalLifecycle {
  protected readonly db: Db
  protected readonly providers: CryptoProviders
  protected readonly redis: Pick<Redis, 'publish'>
  protected readonly wagering: WageringGateOptions

  constructor(options: CryptoWithdrawalServiceOptions) {
    this.db = options.db
    this.providers = options.providers
    this.redis = options.redis
    this.wagering = options.wagering
  }

  async processPending() {
    await this.failExhaustedSubmissions()
    const rows = await this.db.query.cryptoWithdrawal.findMany({
      limit: 20,
      orderBy: [asc(schema.cryptoWithdrawal.createdAt)],
      where: and(
        eq(schema.cryptoWithdrawal.status, 'queued'),
        lt(schema.cryptoWithdrawal.submitAttempts, MAX_SUBMIT_ATTEMPTS),
      ),
    })
    let submitted = 0
    for (const row of rows) {
      // The order is submitted through the provider that owns it, not through
      // "the" adapter: with two crypto providers the old code would have sent
      // every withdrawal to whichever API happened to be wired in.
      const adapter = await findProviderById(
        this.db,
        this.providers,
        row.providerId,
      )
      if (!adapter || !adapter.isConfigured()) {
        continue
      }
      const claimed = await this.claim(row.id)
      if (!claimed) {
        continue
      }
      await this.submit(claimed, adapter)
      submitted += 1
    }
    return submitted
  }

  /**
   * A provider that keeps answering `retry_later` would otherwise be retried
   * forever, holding the player's funds hostage. Once the attempt budget is
   * gone the withdrawal fails and the locked funds are released.
   */
  private async failExhaustedSubmissions() {
    const exhausted = await this.db.query.cryptoWithdrawal.findMany({
      columns: { id: true },
      limit: 20,
      where: and(
        eq(schema.cryptoWithdrawal.status, 'queued'),
        gte(schema.cryptoWithdrawal.submitAttempts, MAX_SUBMIT_ATTEMPTS),
      ),
    })
    for (const row of exhausted) {
      await this.fail(
        row.id,
        'Withdrawal could not be submitted after repeated attempts',
      )
    }
  }

  async reconcileWithdrawals() {
    await this.db
      .update(schema.cryptoWithdrawal)
      .set({
        lastCheckError: 'Submission outcome was not confirmed before recovery',
        status: 'submit_unconfirmed',
      })
      .where(
        and(
          eq(schema.cryptoWithdrawal.status, 'submitting'),
          lt(
            schema.cryptoWithdrawal.updatedAt,
            new Date(Date.now() - STALE_SUBMIT_MS),
          ),
        ),
      )
    const rows = await this.db.query.cryptoWithdrawal.findMany({
      limit: 20,
      orderBy: [asc(schema.cryptoWithdrawal.createdAt)],
      where: and(
        inArray(schema.cryptoWithdrawal.status, [...RECONCILE_STATUSES]),
        gte(
          schema.cryptoWithdrawal.createdAt,
          new Date(Date.now() - RECONCILE_MAX_AGE_MS),
        ),
      ),
    })
    let reconciled = 0
    for (const row of rows) {
      const adapter = await findProviderById(
        this.db,
        this.providers,
        row.providerId,
      )
      if (!adapter || !adapter.isConfigured()) {
        continue
      }
      try {
        const event = await adapter.queryWithdrawal(
          row.id,
          row.externalRefId ?? undefined,
        )
        if (event) {
          await this.handleWithdrawalEvent(row.providerId, event)
          reconciled += 1
        } else if (await this.expireUnreconciled(row)) {
          reconciled += 1
          continue
        }
        await this.db
          .update(schema.cryptoWithdrawal)
          .set({
            lastCheckError: null,
            lastCheckedAt: new Date(),
          })
          .where(eq(schema.cryptoWithdrawal.id, row.id))
      } catch (error) {
        await this.db
          .update(schema.cryptoWithdrawal)
          .set({
            lastCheckError: errorMessage(error).slice(0, 500),
            lastCheckedAt: new Date(),
          })
          .where(eq(schema.cryptoWithdrawal.id, row.id))
      }
    }
    return reconciled
  }

  /**
   * A provider that never acknowledges a submission leaves the row in limbo and
   * the player's funds locked. Once the grace window passes, the withdrawal is
   * failed so the locked amount is released; operators must reconcile manually
   * if the provider eventually pays out.
   */
  private async expireUnreconciled(row: CryptoWithdrawalRow) {
    // `pending_approval` waits on an approval step inside the provider's own
    // back office; the player cannot act on it. It used to be exempted from
    // every timeout, which meant an order stuck there held the stake forever.
    // It still gets a much longer window than a plain unacknowledged submit,
    // because a payout may already be queued on the provider side.
    const pendingApproval = row.status === 'pending_approval'
    const graceMs = pendingApproval
      ? PENDING_APPROVAL_GRACE_MS
      : STALE_SUBMIT_MS * 30
    if (Date.now() - row.createdAt.getTime() < graceMs) {
      return false
    }
    await this.fail(
      row.id,
      pendingApproval
        ? 'Provider approval never completed; released for manual review'
        : 'Provider never confirmed this withdrawal; released for manual review',
    )
    return true
  }

  async handleWithdrawalEvent(providerId: string, event: WithdrawalEvent) {
    if (!event.merchantOrderNo) {
      throw badRequest('Withdrawal callback request ID is missing')
    }
    const row = await this.db.query.cryptoWithdrawal.findFirst({
      where: and(
        eq(schema.cryptoWithdrawal.id, event.merchantOrderNo),
        eq(schema.cryptoWithdrawal.providerId, providerId),
      ),
    })
    if (!row) {
      throw notFound('Withdrawal not found')
    }
    assertWithdrawalEventMatches(row, event)
    if (isTerminalPaymentStatus(row.status)) {
      return
    }
    if (event.status === 'succeeded') {
      await this.complete(row, event)
      return
    }
    if (event.status === 'failed') {
      await this.fail(row.id, event.failureReason ?? 'Crypto withdrawal failed')
      return
    }
    // The status machine decides the legal predecessors; the same list is
    // repeated in the WHERE clause so a concurrent webhook cannot regress the
    // row between the read above and this write.
    const sources = transitionSources('cryptoWithdrawal', event.status)
    if (sources.length === 0) {
      return
    }
    await this.db
      .update(schema.cryptoWithdrawal)
      .set({
        externalRefId: event.providerBatchId ?? row.externalRefId,
        lastCheckError: null,
        lastCheckedAt: new Date(),
        providerPayload: event.providerPayload,
        status: event.status,
        txHash: event.txHash ?? row.txHash,
      })
      .where(
        and(
          eq(schema.cryptoWithdrawal.id, row.id),
          inArray(schema.cryptoWithdrawal.status, sources),
        ),
      )
  }

  private claim(withdrawalId: string) {
    return this.db
      .update(schema.cryptoWithdrawal)
      .set({
        status: 'submitting',
        submitAttempts: sql`${schema.cryptoWithdrawal.submitAttempts} + 1`,
      })
      .where(
        and(
          eq(schema.cryptoWithdrawal.id, withdrawalId),
          eq(schema.cryptoWithdrawal.status, 'queued'),
          lt(schema.cryptoWithdrawal.submitAttempts, MAX_SUBMIT_ATTEMPTS),
        ),
      )
      .returning()
      .then((rows) => rows[0] ?? null)
  }

  private async submit(row: CryptoWithdrawalRow, adapter: CryptoProvider) {
    try {
      const active = await findCurrency(this.db, row.currencyCode)
      const result = await adapter.submitWithdrawal({
        amount: row.amount,
        asset: { chain: row.chain, symbol: row.symbol },
        currency: row.currencyCode,
        decimals: active.decimals,
        destination: row.toAddress,
        platformFee: row.platformFee,
        requestId: row.id,
      })
      await this.db
        .update(schema.cryptoWithdrawal)
        .set({
          externalRefId: result.externalRefId,
          fee: result.providerFee,
          lastCheckError: null,
          providerFee: result.providerFee,
          status: result.status,
          submittedAt: new Date(),
        })
        .where(
          and(
            eq(schema.cryptoWithdrawal.id, row.id),
            eq(schema.cryptoWithdrawal.status, 'submitting'),
          ),
        )
    } catch (error) {
      const failureClass = failureClassOf(error)
      if (failureClass === 'rejected') {
        await this.fail(row.id, errorMessage(error))
        return
      }
      const retryable = failureClass === 'retry_later'
      const next = retryable ? 'queued' : 'submit_unconfirmed'
      const sources = transitionSources('cryptoWithdrawal', next)
      // The guard matters: a webhook may have settled this withdrawal while the
      // submit call was in flight. Without the status predicate this write would
      // move a `succeeded` row back to `queued` and the runtime would submit the
      // same payout a second time.
      await this.db
        .update(schema.cryptoWithdrawal)
        .set({
          lastCheckError: errorMessage(error).slice(0, 500),
          status: next,
        })
        .where(
          and(
            eq(schema.cryptoWithdrawal.id, row.id),
            inArray(schema.cryptoWithdrawal.status, sources),
          ),
        )
    }
  }

  private async complete(row: CryptoWithdrawalRow, event: WithdrawalEvent) {
    const providerFee = event.providerFee ?? row.providerFee
    const result = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.cryptoWithdrawal)
        .where(eq(schema.cryptoWithdrawal.id, row.id))
        .for('update')
      if (!locked) {
        throw notFound('Withdrawal not found')
      }
      if (isTerminalPaymentStatus(locked.status)) {
        // `failed`/`cancelled` already released the lock. Settling it again
        // would debit the player for a payout the platform never made.
        return null
      }
      const settled = await settleLockInTransaction(tx, {
        idempotencyKey: `crypto-withdrawal:${locked.id}:settle`,
        lockedAmount: locked.amount,
        payout: 0n,
        reference: {
          referenceId: locked.id,
          referenceType: WALLET_REFERENCES.withdraw,
        },
        walletId: locked.walletId,
      })
      await tx
        .update(schema.cryptoWithdrawal)
        .set({
          externalRefId: event.providerBatchId ?? locked.externalRefId,
          failureReason: null,
          fee: providerFee,
          ledgerSettleTransactionId: settled.transactionId,
          providerFee,
          providerPayload: event.providerPayload,
          settledAt: new Date(),
          status: 'succeeded',
          txHash: event.txHash ?? locked.txHash,
        })
        .where(eq(schema.cryptoWithdrawal.id, locked.id))
      return locked
    })
    if (result) {
      await publishWalletBalance(
        this.redis,
        this.db,
        result.userId,
        result.currencyCode,
      )
    }
  }

  protected async fail(withdrawalId: string, reason: string) {
    const result = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.cryptoWithdrawal)
        .where(eq(schema.cryptoWithdrawal.id, withdrawalId))
        .for('update')
      if (!locked || isTerminalPaymentStatus(locked.status)) {
        return null
      }
      const unlocked = await unlockInTransaction(tx, {
        amount: locked.amount,
        idempotencyKey: `crypto-withdrawal:${locked.id}:unlock`,
        reference: {
          referenceId: locked.id,
          referenceType: WALLET_REFERENCES.withdrawUnlock,
        },
        walletId: locked.walletId,
      })
      await tx
        .update(schema.cryptoWithdrawal)
        .set({
          failureReason: reason.slice(0, 500),
          ledgerUnlockTransactionId: unlocked.transactionId,
          settledAt: new Date(),
          status: 'failed',
        })
        .where(eq(schema.cryptoWithdrawal.id, locked.id))
      return locked
    })
    if (result) {
      await publishWalletBalance(
        this.redis,
        this.db,
        result.userId,
        result.currencyCode,
      )
    }
  }
}
