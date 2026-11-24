import { randomUUID } from 'node:crypto'

import { and, eq, inArray, ne } from 'drizzle-orm'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { badRequest, conflict, notFound } from '@/lib/domain-errors'
import { recordChargebackDebtInTransaction } from '@/modules/risk/service'
import { chargebackInTransaction } from '@/modules/wallet/ledger'
import { ensureWallet, publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import type { RefundEvent } from '../port'
import { transitionSources } from '../state'
import { hashPaymentRequest } from '../util'

const REFUND_STATUS = {
  failed: 'failed',
  pending: 'pending',
  succeeded: 'succeeded',
} as const

/**
 * Fiat refunds are a single stateless operation invoked only by the payment
 * webhook, so this is a function rather than a class: nothing injects it across
 * module boundaries and it holds no state of its own.
 */
export async function handleRefundEvent(
  db: Db,
  redis: Pick<Redis, 'publish'>,
  providerId: string,
  event: RefundEvent,
) {
  if (event.type !== 'refund') {
    throw new Error('Expected a fiat refund event')
  }
  const refundAmount = event.amount ?? 0n
  if (refundAmount <= 0n) {
    throw badRequest('Refund amount must be positive')
  }
  const original = await db.query.fiatOrder.findFirst({
    where: and(
      eq(schema.fiatOrder.providerId, providerId),
      eq(schema.fiatOrder.merchantOrderNo, event.merchantOrderNo),
      eq(schema.fiatOrder.type, 'deposit'),
    ),
  })
  if (!original) {
    throw notFound('Original fiat deposit not found')
  }
  if (event.currency && event.currency !== original.currencyCode) {
    throw badRequest('Fiat refund currency mismatch')
  }
  if (refundAmount > original.amount) {
    throw badRequest('Fiat refund exceeds original deposit')
  }
  if (!original.ledgerTransactionId) {
    throw conflict('Fiat deposit has not been credited')
  }

  const requestHash = hashPaymentRequest({
    amount: refundAmount,
    currency: original.currencyCode,
    merchantOrderNo: event.merchantOrderNo,
    providerOrderNo: event.providerOrderId,
  })
  const result = await db.transaction(async (tx) => {
    const [lockedOriginal] = await tx
      .select()
      .from(schema.fiatOrder)
      .where(eq(schema.fiatOrder.id, original.id))
      .for('update')
    if (!lockedOriginal || !lockedOriginal.ledgerTransactionId) {
      throw conflict('Fiat deposit has not been credited')
    }

    const existing = await tx.query.fiatOrder.findFirst({
      where: and(
        eq(schema.fiatOrder.providerId, providerId),
        eq(schema.fiatOrder.providerOrderNo, event.providerOrderId),
        eq(schema.fiatOrder.type, 'refund'),
      ),
    })
    if (existing && existing.amount !== refundAmount) {
      throw conflict('Fiat refund identifier is already in use')
    }
    if (existing?.status === 'succeeded') {
      return null
    }

    const refundId = existing?.id ?? randomUUID()
    const refundStatus = REFUND_STATUS[event.status]
    const failureReason =
      event.status === 'failed'
        ? (event.failureReason ?? 'Fiat refund failed').slice(0, 500)
        : null
    await (existing
      ? tx
          .update(schema.fiatOrder)
          .set({
            failureReason,
            providerPayload: event.providerPayload,
            status: refundStatus,
          })
          .where(
            and(
              eq(schema.fiatOrder.id, refundId),
              // `succeeded` is terminal for a refund: the money has already
              // gone back, so a late `failed` callback must not mark it
              // otherwise or the running refund total would under-count it.
              inArray(schema.fiatOrder.status, [
                'pending',
                'processing',
                'failed',
              ]),
            ),
          )
      : tx.insert(schema.fiatOrder).values({
          amount: refundAmount,
          currencyCode: lockedOriginal.currencyCode,
          failureReason,
          id: refundId,
          idempotencyKey: `fiat-refund:${providerId}:${event.providerOrderId}`,
          merchantOrderNo: event.merchantOrderNo,
          originalOrderId: lockedOriginal.id,
          providerId,
          providerOrderNo: event.providerOrderId,
          providerPayload: event.providerPayload,
          requestHash,
          routeId: lockedOriginal.routeId,
          status: refundStatus,
          type: 'refund',
          userId: lockedOriginal.userId,
        }))

    if (event.status !== 'succeeded') {
      return null
    }

    const refunds = await tx.query.fiatOrder.findMany({
      columns: { amount: true },
      where: and(
        eq(schema.fiatOrder.providerId, providerId),
        eq(schema.fiatOrder.originalOrderId, lockedOriginal.id),
        eq(schema.fiatOrder.type, 'refund'),
        eq(schema.fiatOrder.status, 'succeeded'),
        ne(schema.fiatOrder.id, refundId),
      ),
    })
    const alreadyRefunded = refunds.reduce(
      (total, refund) => total + refund.amount,
      0n,
    )
    if (alreadyRefunded + refundAmount > lockedOriginal.amount) {
      throw conflict('Fiat refunds exceed the original deposit')
    }

    const wallet = await ensureWallet(
      tx,
      lockedOriginal.userId,
      lockedOriginal.currencyCode,
    )
    const mutation = await chargebackInTransaction(tx, {
      amount: refundAmount,
      idempotencyKey: `fiat-refund:${providerId}:${event.providerOrderId}`,
      reference: {
        referenceId: refundId,
        referenceType: WALLET_REFERENCES.depositRefund,
      },
      walletId: wallet.id,
    })
    await recordChargebackDebtInTransaction(tx, {
      amount: refundAmount,
      balanceAfter: mutation.balanceAfter,
      currency: lockedOriginal.currencyCode,
      referenceId: refundId,
      userId: lockedOriginal.userId,
    })
    if (lockedOriginal.status !== 'succeeded') {
      throw conflict('Refund targets a deposit that never settled')
    }
    await tx
      .update(schema.fiatOrder)
      .set({
        failureReason: null,
        ledgerTransactionId: mutation.transactionId,
        providerPayload: event.providerPayload,
        settledAt: new Date(),
        status: 'succeeded',
        walletId: wallet.id,
      })
      .where(
        and(
          eq(schema.fiatOrder.id, refundId),
          // `succeeded` must stay terminal even if two workers process the
          // same callback; the ledger key already makes the money idempotent,
          // this keeps the row consistent with it.
          inArray(
            schema.fiatOrder.status,
            transitionSources('fiatOrder', 'succeeded'),
          ),
        ),
      )
    return {
      currency: lockedOriginal.currencyCode,
      userId: lockedOriginal.userId,
    }
  })
  if (result) {
    await publishWalletBalance(redis, db, result.userId, result.currency)
  }
}
