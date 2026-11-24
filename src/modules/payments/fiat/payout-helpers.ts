import * as z from 'zod'

import type { Db } from '@/db'
import { currency as findCurrency } from '@/lib/currency'
import { formatAmount } from '@/lib/money'

import { findFiatRouteCode } from './order'
import type { FiatOrderRow } from './order'
import type { FiatRecipient } from './port'
import { FiatPayout } from './schema'
import type { FiatPayoutResponse } from './schema'

export interface PayoutRequestPayload {
  bankCode?: string
  ext1?: string
  ext2?: string
  ext3?: string
  receiveAccount: string
  receiveAccountExpireAt?: string
  recipient: FiatRecipient
}

const RecipientSchema = z.object({
  address: z.string(),
  birthday: z.string().optional(),
  city: z.string(),
  country: z.string(),
  email: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string(),
  postalCode: z.string(),
  state: z.string(),
})

const PayoutRequestPayloadSchema = z.object({
  bankCode: z.string().optional(),
  ext1: z.string().optional(),
  ext2: z.string().optional(),
  ext3: z.string().optional(),
  receiveAccount: z.string(),
  receiveAccountExpireAt: z.string().optional(),
  recipient: RecipientSchema,
})

export function requestPayload(row: FiatOrderRow): PayoutRequestPayload {
  // The payload round-trips through jsonb, so it must be validated instead of
  // asserted: a shape change or a hand-edited row would otherwise flow straight
  // into the provider request.
  const parsed = PayoutRequestPayloadSchema.safeParse(row.requestPayload)
  if (!parsed.success) {
    throw new Error('Fiat payout request payload is invalid')
  }
  return parsed.data
}

export async function payoutResponse(
  db: Db,
  row: FiatOrderRow,
): Promise<FiatPayoutResponse> {
  const active = await findCurrency(db, row.currencyCode)
  const routeCode = await findFiatRouteCode(db, row.routeId)
  return FiatPayout.parse({
    amount: formatAmount(row.amount, active.decimals),
    confirmUrl: row.confirmUrl,
    createdAt: row.createdAt.toISOString(),
    currency: row.currencyCode,
    failureReason: row.failureReason,
    id: row.id,
    needUserConfirm: row.needUserConfirm,
    payoutAmount: formatAmount(row.payoutAmount ?? 0n, active.decimals),
    routeCode,
    status: row.status,
    type: 'payout',
    updatedAt: row.updatedAt.toISOString(),
    userFee: formatAmount(row.userFee, active.decimals),
  })
}
