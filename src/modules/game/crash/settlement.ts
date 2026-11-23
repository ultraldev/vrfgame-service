import { and, eq, inArray, sql } from 'drizzle-orm'

import * as schema from '@/db/schema'
import { settleLockInTransaction } from '@/modules/wallet/ledger'
import type { WalletTransaction } from '@/modules/wallet/ledger'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

/**
 * Settles every bet still `active` for a round. Must run inside a transaction
 * that already holds the round's advisory lock and has marked the round
 * crashed; both the crash handler and the recovery sweep use it.
 */
export async function settleActiveBets(
  tx: WalletTransaction,
  gameId: string,
  roundId: string,
) {
  const activeBets = await tx
    .select()
    .from(schema.gameBet)
    .where(
      and(
        eq(schema.gameBet.gameId, gameId),
        eq(schema.gameBet.status, 'active'),
        sql`${schema.gameBet.result} ->> 'roundId' = ${roundId}`,
      ),
    )
    .for('update')

  for (const bet of activeBets) {
    // One transaction/connection serializes the loss settlements.
    await settleLockInTransaction(tx, {
      idempotencyKey: `${bet.id}:lost`,
      lockedAmount: bet.amount,
      payout: 0n,
      reference: {
        referenceId: bet.id,
        referenceType: WALLET_REFERENCES.crashLoss,
      },
      walletId: bet.walletId,
    })
  }
  if (activeBets.length > 0) {
    await tx
      .update(schema.gameBet)
      .set({ payout: 0n, status: 'lost' })
      .where(
        inArray(
          schema.gameBet.id,
          activeBets.map((bet) => bet.id),
        ),
      )
  }
  return activeBets
}
