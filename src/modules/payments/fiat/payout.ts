import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'

import * as schema from '@/db/schema'
import {
  badRequest,
  conflict,
  notFound,
  serviceUnavailable,
} from '@/lib/domain-errors'
import { findErrorCode } from '@/lib/errors'
import { ceilBps, parseAmount } from '@/lib/money'
import {
  assertWithdrawalAllowed,
  assertWithdrawalWithinDailyLimitInTransaction,
} from '@/modules/risk/service'
import { assertWageringAllowedInTransaction } from '@/modules/risk/wagering'
import { lockInTransaction } from '@/modules/wallet/ledger'
import { ensureWallet, publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { findProviderById } from '../registry'
import { requireEnabledFiatRoute } from '../service'
import { hashPaymentRequest } from '../util'
import { listFiatOrders } from './order'
import { payoutResponse } from './payout-helpers'
import type { PayoutRequestPayload } from './payout-helpers'
import { FiatPayoutLifecycle } from './payout-lifecycle'
import type { FiatRecipient } from './port'
import type { FiatHistoryFilters } from './schema'
import { resolveFiatPayoutAccount } from './util'

interface RequestPayoutInput {
  amount: string
  bankCode?: string
  currency: string
  ext1?: string
  ext2?: string
  ext3?: string
  idempotencyKey: string
  receiveAccount: string
  receiveAccountExpireAt?: string
  recipient?: FiatRecipient
  routeCode: string
}

export class FiatPayoutService extends FiatPayoutLifecycle {
  async request(input: RequestPayoutInput, userId: string) {
    await assertWithdrawalAllowed(this.db, userId)
    const context = await this.context(input, userId)
    const {
      currency,
      payoutAmount,
      payload,
      provider,
      requestHash,
      route,
      userFee,
    } = context
    const existing = await this.db.query.fiatOrder.findFirst({
      where: and(
        eq(schema.fiatOrder.userId, userId),
        eq(schema.fiatOrder.idempotencyKey, input.idempotencyKey),
      ),
    })
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw conflict(
          'Idempotency key was already used with different parameters',
        )
      }
      return payoutResponse(this.db, existing)
    }

    const wallet = await ensureWallet(this.db, userId, currency.code)
    const orderId = randomUUID()
    const review =
      route.reviewWithdrawAmount !== null &&
      context.amount >= route.reviewWithdrawAmount

    try {
      const created = await this.db.transaction(async (tx) => {
        await assertWithdrawalWithinDailyLimitInTransaction(
          tx,
          userId,
          currency.code,
          context.amount,
        )
        await assertWageringAllowedInTransaction(
          tx,
          userId,
          currency.code,
          context.amount,
          this.wagering,
        )
        const hold = await lockInTransaction(tx, {
          amount: context.amount,
          idempotencyKey: `fiat-payout:${orderId}:lock`,
          reference: {
            referenceId: orderId,
            referenceType: WALLET_REFERENCES.withdrawLock,
          },
          walletId: wallet.id,
        })
        const [order] = await tx
          .insert(schema.fiatOrder)
          .values({
            amount: context.amount,
            currencyCode: currency.code,
            id: orderId,
            idempotencyKey: input.idempotencyKey,
            ledgerLockTransactionId: hold.transactionId,
            merchantOrderNo: orderId,
            payoutAmount,
            providerFee: route.payoutFeeFixed,
            providerId: provider.id,
            requestHash,
            requestPayload: { ...payload },
            routeId: route.id,
            status: review ? 'pending_review' : 'queued',
            type: 'payout',
            userFee,
            userId,
            walletId: wallet.id,
          })
          .returning()
        if (!order) {
          throw new Error('Failed to create fiat payout')
        }
        return order
      })
      await publishWalletBalance(this.redis, this.db, userId, currency.code)
      return payoutResponse(this.db, created)
    } catch (error) {
      if (findErrorCode(error) !== '23505') {
        throw error
      }
      const replay = await this.db.query.fiatOrder.findFirst({
        where: and(
          eq(schema.fiatOrder.userId, userId),
          eq(schema.fiatOrder.idempotencyKey, input.idempotencyKey),
        ),
      })
      if (!replay || replay.requestHash !== requestHash) {
        throw conflict(
          'Idempotency key was already used with different parameters',
        )
      }
      return payoutResponse(this.db, replay)
    }
  }

  private async context(input: RequestPayoutInput, userId: string) {
    const selection = await requireEnabledFiatRoute(
      this.db,
      input.routeCode,
      input.currency,
      'withdrawal',
    )
    const { currency, provider, route } = selection
    const adapter = this.providers.require(provider.code)
    if (!adapter.isConfigured()) {
      throw serviceUnavailable(
        `Payment provider '${provider.code}' is not configured`,
      )
    }
    if (currency.decimals !== adapter.orderDecimals) {
      throw serviceUnavailable('Fiat route currency precision is not supported')
    }
    const amount = parseAmount(input.amount, currency.decimals)
    if (amount <= 0n) {
      throw badRequest('Withdrawal amount must be positive')
    }
    if (route.minWithdrawAmount !== null && amount < route.minWithdrawAmount) {
      throw badRequest('Withdrawal amount is below the route minimum')
    }
    if (route.maxWithdrawAmount !== null && amount > route.maxWithdrawAmount) {
      throw badRequest('Withdrawal amount exceeds the route maximum')
    }
    const userFee = ceilBps(amount, route.payoutFeeRateBps)
    const payoutAmount = amount - userFee
    if (payoutAmount <= 0n) {
      throw badRequest('Withdrawal amount must exceed the user fee')
    }
    const account = resolveFiatPayoutAccount({
      receiveAccount: input.receiveAccount,
      receiveAccountExpireAt: input.receiveAccountExpireAt,
      recipient: input.recipient,
      route,
      userId,
    })
    const payload: PayoutRequestPayload = {
      bankCode: input.bankCode,
      ext1: input.ext1,
      ext2: input.ext2,
      ext3: input.ext3,
      ...account,
    }
    const requestHash = hashPaymentRequest({
      amount,
      bankCode: input.bankCode ?? '',
      currency: currency.code,
      ext1: input.ext1 ?? '',
      ext2: input.ext2 ?? '',
      ext3: input.ext3 ?? '',
      provider: provider.code,
      receiveAccount: account.receiveAccount,
      receiveAccountExpireAt: account.receiveAccountExpireAt,
      recipient: JSON.stringify(account.recipient),
      route: route.code,
    })
    return {
      amount,
      currency,
      payload,
      payoutAmount,
      provider,
      requestHash,
      route,
      userFee,
    }
  }

  async approveReview(orderId: string) {
    const row = await this.db.query.fiatOrder.findFirst({
      where: and(
        eq(schema.fiatOrder.id, orderId),
        eq(schema.fiatOrder.type, 'payout'),
      ),
    })
    if (!row) {
      throw notFound('Fiat payout not found')
    }
    if (row.status !== 'pending_review') {
      throw badRequest('Withdrawal is not awaiting review')
    }
    const route = await this.db.query.fiatRoute.findFirst({
      where: eq(schema.fiatRoute.id, row.routeId),
    })
    if (!route) {
      throw notFound('Fiat route not found')
    }
    const adapter = await findProviderById(
      this.db,
      this.providers,
      route.providerId,
    )
    if (!adapter) {
      throw serviceUnavailable('Fiat payout provider is unavailable')
    }
    if (!adapter.isConfigured()) {
      throw serviceUnavailable(
        `Payment provider '${adapter.code}' is not configured`,
      )
    }
    await assertWithdrawalAllowed(this.db, row.userId)
    const selection = await requireEnabledFiatRoute(
      this.db,
      route.code,
      row.currencyCode,
      'withdrawal',
    )
    if (selection.currency.decimals !== adapter.orderDecimals) {
      throw serviceUnavailable('Fiat route currency precision is not supported')
    }
    const [approved] = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.fiatOrder)
        .where(eq(schema.fiatOrder.id, orderId))
        .for('update')
      if (!locked || locked.status !== 'pending_review') {
        throw badRequest('Withdrawal is not awaiting review')
      }
      await assertWageringAllowedInTransaction(
        tx,
        locked.userId,
        locked.currencyCode,
        0n,
        this.wagering,
      )
      return tx
        .update(schema.fiatOrder)
        .set({ failureReason: null, status: 'queued' })
        .where(
          and(
            eq(schema.fiatOrder.id, orderId),
            eq(schema.fiatOrder.status, 'pending_review'),
          ),
        )
        .returning()
    })
    if (!approved) {
      throw new Error('Failed to approve fiat payout')
    }
    return payoutResponse(this.db, approved)
  }

  async rejectReview(orderId: string, reason?: string) {
    const row = await this.db.query.fiatOrder.findFirst({
      where: and(
        eq(schema.fiatOrder.id, orderId),
        eq(schema.fiatOrder.type, 'payout'),
      ),
    })
    if (!row) {
      throw notFound('Fiat payout not found')
    }
    if (row.status !== 'pending_review') {
      throw badRequest('Withdrawal is not awaiting review')
    }
    await this.fail(orderId, reason?.trim() || 'Rejected by operator', [
      'pending_review',
    ])
    return this.getOrder(row.userId, orderId)
  }

  /**
   * Player-facing exit for an order that is waiting on manual review. Before
   * this existed, `pending_review` was a dead end: the funds stayed locked and
   * nothing could move the order on.
   */
  async cancel(orderId: string, userId: string) {
    const row = await this.db.query.fiatOrder.findFirst({
      where: and(
        eq(schema.fiatOrder.id, orderId),
        eq(schema.fiatOrder.userId, userId),
        eq(schema.fiatOrder.type, 'payout'),
      ),
    })
    if (!row) {
      throw notFound('Fiat payout not found')
    }
    if (row.status !== 'pending_review') {
      throw badRequest('Only withdrawals awaiting review can be cancelled')
    }
    await this.fail(row.id, 'Cancelled by player', ['pending_review'])
    return this.getOrder(userId, orderId)
  }

  async getOrder(userId: string, orderId: string) {
    const row = await this.db.query.fiatOrder.findFirst({
      where: and(
        eq(schema.fiatOrder.id, orderId),
        eq(schema.fiatOrder.userId, userId),
        eq(schema.fiatOrder.type, 'payout'),
      ),
    })
    if (!row) {
      throw notFound('Fiat payout not found')
    }
    return payoutResponse(this.db, row)
  }

  listOrders(userId: string, query: FiatHistoryFilters) {
    return listFiatOrders(this.db, userId, 'payout', query, (row) =>
      payoutResponse(this.db, row),
    )
  }
}
