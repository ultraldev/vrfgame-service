import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'

import * as schema from '@/db/schema'
import { creditInTransaction } from '@/modules/wallet/ledger'
import type { WalletTransaction } from '@/modules/wallet/ledger'
import type { WalletReferenceType } from '@/modules/wallet/util'

export async function creditPromotionGrantInTransaction(
  tx: WalletTransaction,
  input: {
    amount: bigint
    currencyCode: string
    grantType: string
    grantedAt: Date
    idempotencyKey: string
    metadata?: Record<string, unknown>
    referenceId: string
    referenceType: WalletReferenceType
    userId: string
    walletId: string
  },
) {
  const [grant] = await tx
    .insert(schema.promotionGrant)
    .values({
      amount: input.amount,
      currencyCode: input.currencyCode,
      grantType: input.grantType,
      grantedAt: input.grantedAt,
      id: randomUUID(),
      metadata: input.metadata,
      referenceId: input.referenceId,
      userId: input.userId,
    })
    .onConflictDoNothing({
      target: [
        schema.promotionGrant.userId,
        schema.promotionGrant.grantType,
        schema.promotionGrant.referenceId,
      ],
    })
    .returning()
  if (!grant) {
    return null
  }

  const mutation = await creditInTransaction(tx, {
    amount: input.amount,
    idempotencyKey: input.idempotencyKey,
    reference: {
      referenceId: input.referenceId,
      referenceType: input.referenceType,
    },
    walletId: input.walletId,
  })
  await tx
    .update(schema.promotionGrant)
    .set({ walletTransactionId: mutation.transactionId })
    .where(eq(schema.promotionGrant.id, grant.id))
  return {
    amount: grant.amount,
    grantedAt: grant.grantedAt,
    transactionId: mutation.transactionId,
  }
}
