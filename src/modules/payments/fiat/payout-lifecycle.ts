import { and, asc, eq, inArray, lt } from 'drizzle-orm'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { badRequest, notFound } from '@/lib/domain-errors'
import { errorMessage } from '@/lib/errors'
import type { WageringGateOptions } from '@/modules/risk/wagering'
import {
  settleLockInTransaction,
  unlockInTransaction,
} from '@/modules/wallet/ledger'
import { publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import type { WithdrawalEvent } from '../port'
import { failureClassOf } from '../port'
import type { FiatProviders } from '../registry'
import { findProviderById } from '../registry'
import { transitionSources } from '../state'
import type { FiatOrderRow } from './order'
import { requestPayload } from './payout-helpers'

const RECONCILE_AFTER_MS = 5 * 60 * 1000
const STALE_SUBMIT_MS = 2 * 60 * 1000
const UNRECONCILED_GRACE_MS = 6 * 60 * 60 * 1000
const APPROVAL_GRACE_MS = 24 * 60 * 60 * 1000

export interface FiatPayoutServiceOptions {
  db: Db
  providers: FiatProviders
  redis: Pick<Redis, 'publish'>
  wagering: WageringGateOptions
}

export class FiatPayoutLifecycle {
  protected readonly providers: FiatProviders
  protected readonly db: Db
  protected readonly redis: Pick<Redis, 'publish'>
  protected readonly wagering: WageringGateOptions

  constructor(options: FiatPayoutServiceOptions) {
    this.providers = options.providers
    this.db = options.db
    this.redis = options.redis
    this.wagering = options.wagering
  }

  async processPending() {
    await this.db
      .update(schema.fiatOrder)
      .set({
        failureReason: 'Submission outcome was not confirmed before recovery',
        status: 'submit_unconfirmed',
      })
      .where(
        and(
          eq(schema.fiatOrder.type, 'payout'),
          eq(schema.fiatOrder.status, 'submitting'),
          lt(
            schema.fiatOrder.updatedAt,
            new Date(Date.now() - STALE_SUBMIT_MS),
          ),
        ),
      )
    const rows = await this.db.query.fiatOrder.findMany({
      limit: 20,
      orderBy: [asc(schema.fiatOrder.createdAt)],
      where: and(
        eq(schema.fiatOrder.type, 'payout'),
        eq(schema.fiatOrder.status, 'queued'),
      ),
    })
    let submitted = 0
    for (const row of rows) {
      const claimed = await this.claim(row.id)
      if (!claimed) {
        continue
      }
      await this.submit(claimed)
      submitted += 1
    }
    return submitted
  }

  async handlePayoutEvent(providerId: string, event: WithdrawalEvent) {
    const row = await this.db.query.fiatOrder.findFirst({
      where: and(
        eq(schema.fiatOrder.providerId, providerId),
        eq(schema.fiatOrder.merchantOrderNo, event.merchantOrderNo),
        eq(schema.fiatOrder.type, 'payout'),
      ),
    })
    if (!row) {
      throw notFound('Fiat payout not found')
    }
    if (
      row.payoutAmount !== null &&
      event.amount !== undefined &&
      event.amount !== row.payoutAmount
    ) {
      throw badRequest('Fiat payout callback amount mismatch')
    }
    if (event.status === 'succeeded') {
      await this.settle(row, event)
      return
    }
    if (event.status === 'failed') {
      await this.fail(
        row.id,
        event.failureReason ?? 'Fiat payout failed',
        undefined,
        event,
      )
      return
    }
    const next = row.status === 'pending_approval' ? row.status : 'processing'
    const sources = transitionSources('fiatOrder', next)
    if (sources.length === 0) {
      return
    }
    await this.db
      .update(schema.fiatOrder)
      .set({
        providerOrderNo: event.providerOrderId ?? row.providerOrderNo,
        providerPayload: event.providerPayload,
        status: next,
      })
      .where(
        and(
          eq(schema.fiatOrder.id, row.id),
          inArray(schema.fiatOrder.status, sources),
        ),
      )
  }

  async reconcilePayouts() {
    const rows = await this.db.query.fiatOrder.findMany({
      limit: 50,
      orderBy: [asc(schema.fiatOrder.createdAt)],
      where: and(
        eq(schema.fiatOrder.type, 'payout'),
        inArray(schema.fiatOrder.status, [
          'submit_unconfirmed',
          'processing',
          'pending_approval',
        ]),
        lt(
          schema.fiatOrder.createdAt,
          new Date(Date.now() - RECONCILE_AFTER_MS),
        ),
      ),
    })
    let processed = 0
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
        const result = await adapter.queryPayout(row.merchantOrderNo)
        if (!result.found) {
          if (result.reason === 'retryable_error') {
            await this.db
              .update(schema.fiatOrder)
              .set({
                failureReason: (
                  result.failureReason ?? 'Fiat payout query failed'
                ).slice(0, 500),
              })
              .where(eq(schema.fiatOrder.id, row.id))
            continue
          }
          if (await this.expireUnreconciledPayout(row)) {
            processed += 1
          }
          continue
        }
        if (result.status === 'succeeded') {
          await this.settle(row, result)
          processed += 1
        } else if (result.status === 'failed') {
          await this.fail(
            row.id,
            result.failureReason ?? 'Fiat payout failed',
            undefined,
            result,
          )
          processed += 1
        } else {
          const next = result.needUserConfirm
            ? 'pending_approval'
            : 'processing'
          const sources = transitionSources('fiatOrder', next)
          await this.db
            .update(schema.fiatOrder)
            .set({
              confirmUrl: result.confirmUrl ?? row.confirmUrl,
              needUserConfirm: result.needUserConfirm ?? row.needUserConfirm,
              providerOrderNo: result.providerOrderId ?? row.providerOrderNo,
              providerPayload: result.providerPayload,
              status: next,
            })
            .where(
              and(
                eq(schema.fiatOrder.id, row.id),
                inArray(schema.fiatOrder.status, sources),
              ),
            )
          // Do not expire a payout the provider still acknowledges: releasing
          // the funds while the transfer may still complete would double-pay.
          // Only unknown orders (handled above) are safe to fail automatically.
        }
      } catch (error) {
        await this.db
          .update(schema.fiatOrder)
          .set({ failureReason: errorMessage(error).slice(0, 500) })
          .where(eq(schema.fiatOrder.id, row.id))
      }
    }
    return processed
  }

  /**
   * Providers that never acknowledge a payout leave the order (and the locked
   * funds) stuck forever. After the grace window the payout is failed so the
   * amount returns to the wallet; a genuinely paid-out order must then be
   * reconciled by an operator.
   */
  private async expireUnreconciledPayout(row: FiatOrderRow) {
    const age = Date.now() - row.createdAt.getTime()
    // `pending_approval` waits on the player completing the provider's
    // confirmation page. If they never do, the order must not hold the funds
    // forever.
    const grace =
      row.status === 'pending_approval'
        ? APPROVAL_GRACE_MS
        : UNRECONCILED_GRACE_MS
    if (age < grace) {
      return false
    }
    await this.fail(
      row.id,
      'Provider never confirmed this payout; released for manual review',
    )
    return true
  }

  private claim(orderId: string) {
    return this.db
      .update(schema.fiatOrder)
      .set({ status: 'submitting' })
      .where(
        and(
          eq(schema.fiatOrder.id, orderId),
          eq(schema.fiatOrder.status, 'queued'),
        ),
      )
      .returning()
      .then((rows) => rows[0] ?? null)
  }

  private async submit(row: FiatOrderRow) {
    const route = await this.db.query.fiatRoute.findFirst({
      where: eq(schema.fiatRoute.id, row.routeId),
    })
    if (!route) {
      await this.fail(row.id, 'Fiat route not found')
      return
    }
    const provider = await findProviderById(
      this.db,
      this.providers,
      row.providerId,
    )
    if (!provider || !provider.isConfigured()) {
      await this.fail(row.id, 'Payment provider is not configured')
      return
    }
    try {
      const payload = requestPayload(row)
      const result = await provider.createPayout({
        amount: row.payoutAmount ?? row.amount,
        bankCode: payload.bankCode,
        currency: row.currencyCode,
        ext1: payload.ext1,
        ext2: payload.ext2,
        ext3: payload.ext3,
        merchantOrderNo: row.merchantOrderNo,
        providerPaymentCode: route.providerPaymentCode,
        receiveAccount: payload.receiveAccount,
        receiveAccountExpireAt: payload.receiveAccountExpireAt,
        recipient: payload.recipient,
        userId: row.userId,
      })
      await this.db
        .update(schema.fiatOrder)
        .set({
          confirmUrl: result.confirmUrl,
          needUserConfirm: result.needUserConfirm,
          providerOrderNo: result.providerOrderId,
          status: result.needUserConfirm ? 'pending_approval' : 'processing',
          submittedAt: new Date(),
        })
        .where(
          and(
            eq(schema.fiatOrder.id, row.id),
            eq(schema.fiatOrder.status, 'submitting'),
          ),
        )
    } catch (error) {
      const retryable = failureClassOf(error) === 'retry_later'
      if (retryable) {
        await this.fail(row.id, errorMessage(error))
        return
      }
      // Guarded like every other transition: a callback may have settled this
      // payout while the provider call was in flight, and moving it back to
      // `submit_unconfirmed` would re-submit an already-paid withdrawal.
      await this.db
        .update(schema.fiatOrder)
        .set({
          failureReason: errorMessage(error).slice(0, 500),
          status: 'submit_unconfirmed',
        })
        .where(
          and(
            eq(schema.fiatOrder.id, row.id),
            eq(schema.fiatOrder.status, 'submitting'),
          ),
        )
    }
  }

  private async settle(
    row: FiatOrderRow,
    provider: {
      providerOrderNo?: string
      providerPayload?: Record<string, unknown>
    } = {},
  ) {
    const result = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.fiatOrder)
        .where(eq(schema.fiatOrder.id, row.id))
        .for('update')
      if (!locked || locked.status === 'succeeded') {
        return null
      }
      if (!locked.walletId) {
        // The wallet reference was nulled out; settling an orphaned order would
        // throw inside the ledger and be retried forever.
        throw new Error(`Fiat payout ${locked.id} has no wallet reference`)
      }
      const settled = await settleLockInTransaction(tx, {
        idempotencyKey: `fiat-payout:${locked.id}:settle`,
        lockedAmount: locked.amount,
        payout: 0n,
        reference: {
          referenceId: locked.id,
          referenceType: WALLET_REFERENCES.withdraw,
        },
        walletId: locked.walletId,
      })
      await tx
        .update(schema.fiatOrder)
        .set({
          confirmUrl: null,
          failureReason: null,
          ledgerSettleTransactionId: settled.transactionId,
          needUserConfirm: false,
          providerOrderNo: provider.providerOrderNo ?? locked.providerOrderNo,
          providerPayload: provider.providerPayload ?? locked.providerPayload,
          settledAt: new Date(),
          status: 'succeeded',
        })
        .where(eq(schema.fiatOrder.id, locked.id))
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

  protected async fail(
    orderId: string,
    reason: string,
    expected?: readonly string[],
    provider: {
      providerOrderNo?: string
      providerPayload?: Record<string, unknown>
    } = {},
  ) {
    const result = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.fiatOrder)
        .where(eq(schema.fiatOrder.id, orderId))
        .for('update')
      if (
        !locked ||
        locked.status === 'succeeded' ||
        locked.status === 'failed' ||
        (expected && !expected.includes(locked.status))
      ) {
        return null
      }
      if (!locked.walletId) {
        throw new Error(`Fiat payout ${locked.id} has no wallet reference`)
      }
      const unlocked = await unlockInTransaction(tx, {
        amount: locked.amount,
        idempotencyKey: `fiat-payout:${locked.id}:unlock`,
        reference: {
          referenceId: locked.id,
          referenceType: WALLET_REFERENCES.withdrawUnlock,
        },
        walletId: locked.walletId,
      })
      await tx
        .update(schema.fiatOrder)
        .set({
          confirmUrl: null,
          failureReason: reason.slice(0, 500),
          ledgerUnlockTransactionId: unlocked.transactionId,
          needUserConfirm: false,
          providerOrderNo: provider.providerOrderNo ?? locked.providerOrderNo,
          providerPayload: provider.providerPayload ?? locked.providerPayload,
          settledAt: new Date(),
          status: 'failed',
        })
        .where(eq(schema.fiatOrder.id, locked.id))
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
