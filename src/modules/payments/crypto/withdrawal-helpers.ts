import type { Db } from '@/db'
import type * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { badRequest } from '@/lib/domain-errors'
import { formatAmount } from '@/lib/money'

import type { WithdrawalEvent } from '../port'
import { Withdrawal } from './schema'
import type { WithdrawalResponse } from './schema'

export type CryptoWithdrawalRow = typeof schema.cryptoWithdrawal.$inferSelect

export async function withdrawalResponse(
  db: Db,
  row: CryptoWithdrawalRow,
): Promise<WithdrawalResponse> {
  const active = await findCurrency(db, row.currencyCode)
  return Withdrawal.parse({
    address: row.toAddress,
    amount: formatAmount(row.amount, active.decimals),
    chain: row.chain,
    createdAt: row.createdAt.toISOString(),
    currency: row.currencyCode,
    decimals: active.decimals,
    failureReason: row.failureReason,
    fee: formatAmount(row.fee, active.decimals),
    feeQuotedAt: row.feeQuotedAt?.toISOString() ?? null,
    id: row.id,
    platformFee: formatAmount(row.platformFee, active.decimals),
    providerFee: formatAmount(row.providerFee, active.decimals),
    quotedFee: formatAmount(row.quotedFee, active.decimals),
    receiveAmount: formatAmount(
      row.amount - row.fee - row.platformFee,
      active.decimals,
    ),
    status: row.status,
    symbol: row.symbol,
    txHash: row.txHash,
    updatedAt: row.updatedAt.toISOString(),
  })
}

export function assertWithdrawalEventMatches(
  row: CryptoWithdrawalRow,
  event: WithdrawalEvent,
) {
  if (
    event.asset &&
    (row.chain !== event.asset.chain || row.symbol !== event.asset.symbol)
  ) {
    throw badRequest('Withdrawal callback asset mismatch')
  }
  if (event.destination && event.destination !== row.toAddress) {
    throw badRequest('Withdrawal callback address mismatch')
  }
  if (event.amount !== undefined && event.amount !== row.amount) {
    throw badRequest('Withdrawal callback amount mismatch')
  }
}

/** Builds the port-level request shared by quote and submit. */
export function providerRequest(
  route: typeof schema.cryptoRoute.$inferSelect,
  currency: typeof schema.currency.$inferSelect,
  amount: bigint,
  destination = '',
) {
  return {
    amount,
    asset: { chain: route.chain, symbol: route.symbol },
    currency: currency.code,
    decimals: currency.decimals,
    destination,
    platformFee: route.payoutFeeFixed,
    requestId: '',
  }
}
