import { and, desc, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { formatAmount } from '@/lib/money'
import type { CryptoWithdrawalService } from '@/modules/payments/crypto/withdrawal'
import { findFiatRouteCode } from '@/modules/payments/fiat/order'
import type { FiatPayoutService } from '@/modules/payments/fiat/payout'

export interface AdminPaymentReviewDeps {
  cryptoWithdrawal: CryptoWithdrawalService
  fiatPayout: FiatPayoutService
}

export async function listPayouts(db: Db, status: string, limit: number) {
  const rows = await db.query.fiatOrder.findMany({
    limit,
    orderBy: [desc(schema.fiatOrder.createdAt)],
    where: and(
      eq(schema.fiatOrder.type, 'payout'),
      eq(schema.fiatOrder.status, status),
    ),
  })
  const items = await Promise.all(
    rows.map(async (row) => {
      const active = await findCurrency(db, row.currencyCode)
      return {
        amount: formatAmount(row.amount, active.decimals),
        createdAt: row.createdAt.toISOString(),
        currency: row.currencyCode,
        failureReason: row.failureReason,
        id: row.id,
        routeCode: await findFiatRouteCode(db, row.routeId),
        status: row.status,
        updatedAt: row.updatedAt.toISOString(),
        userId: row.userId,
      }
    }),
  )
  return { items }
}

export async function approvePayout(
  deps: AdminPaymentReviewDeps,
  orderId: string,
) {
  const result = await deps.fiatPayout.approveReview(orderId)
  return { id: result.id, reason: null, status: result.status }
}

export async function rejectPayout(
  deps: AdminPaymentReviewDeps,
  orderId: string,
  reason?: string,
) {
  const result = await deps.fiatPayout.rejectReview(orderId, reason)
  return {
    id: result.id,
    reason: result.failureReason ?? null,
    status: result.status,
  }
}

export async function listCryptoWithdrawals(
  db: Db,
  status: string,
  limit: number,
) {
  const rows = await db.query.cryptoWithdrawal.findMany({
    limit,
    orderBy: [desc(schema.cryptoWithdrawal.createdAt)],
    where: eq(schema.cryptoWithdrawal.status, status),
  })
  const items = await Promise.all(
    rows.map(async (row) => {
      const active = await findCurrency(db, row.currencyCode)
      return {
        amount: formatAmount(row.amount, active.decimals),
        chain: row.chain,
        createdAt: row.createdAt.toISOString(),
        currency: row.currencyCode,
        failureReason: row.failureReason,
        id: row.id,
        status: row.status,
        symbol: row.symbol,
        toAddress: row.toAddress,
        updatedAt: row.updatedAt.toISOString(),
        userId: row.userId,
      }
    }),
  )
  return { items }
}

export async function approveCryptoWithdrawal(
  deps: AdminPaymentReviewDeps,
  withdrawalId: string,
) {
  const result = await deps.cryptoWithdrawal.approveReview(withdrawalId)
  return { id: result.id, reason: null, status: result.status }
}

export async function rejectCryptoWithdrawal(
  deps: AdminPaymentReviewDeps,
  withdrawalId: string,
  reason?: string,
) {
  const result = await deps.cryptoWithdrawal.rejectReview(withdrawalId, reason)
  return {
    id: result.id,
    reason: result.failureReason ?? null,
    status: result.status,
  }
}
