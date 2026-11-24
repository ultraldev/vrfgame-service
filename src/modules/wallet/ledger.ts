import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { badRequest, conflict, notFound } from '@/lib/domain-errors'
import { findErrorCode } from '@/lib/errors'

import type { WalletReferenceType } from './util'

export type WalletTransaction = Parameters<Parameters<Db['transaction']>[0]>[0]

export interface WalletRef {
  referenceId: string
  referenceType: WalletReferenceType
}

export interface WalletMutationResult {
  balanceAfter: bigint
  currency: string
  /**
   * Locked balance produced by this mutation, or `null` on an idempotent
   * replay. Wallet transactions do not retain the historical locked balance,
   * so substituting the current value would describe a state that never
   * existed.
   */
  lockedBalanceAfter: bigint | null
  replayed: boolean
  transactionId: string
  userId: string
  version: number
}

type WalletState = Pick<
  typeof schema.wallet.$inferSelect,
  'balance' | 'lockedBalance' | 'version'
>

export type LedgerMutation =
  | {
      amount: bigint
      type: 'credit' | 'debit' | 'lock' | 'unlock'
    }
  | {
      amount: bigint
      type: 'chargeback'
    }
  | {
      lockedAmount: bigint
      payout: bigint
      type: 'settle'
    }

interface WalletMutationInput {
  idempotencyKey?: string
  reference: WalletRef
  walletId: string
}

export interface DebitInput extends WalletMutationInput {
  amount: bigint
}

export interface CreditInput extends WalletMutationInput {
  amount: bigint
}

export interface LockInput extends WalletMutationInput {
  amount: bigint
}

export interface UnlockInput extends WalletMutationInput {
  amount: bigint
}

export interface SettleInput extends WalletMutationInput {
  lockedAmount: bigint
  payout: bigint
}

interface WalletMutation {
  balance: bigint
  lockedAmount: bigint | null
  lockedBalance: bigint
  transactionAmount: bigint
  type: 'chargeback' | 'credit' | 'debit' | 'lock' | 'unlock' | 'settle'
  version: number
}

function assertPositiveAmount(amount: bigint, label = 'Amount') {
  if (amount <= 0n) {
    throw badRequest(`${label} must be positive`)
  }
}

export function assertLedgerMutation(mutation: LedgerMutation) {
  if (mutation.type === 'settle') {
    assertPositiveAmount(mutation.lockedAmount, 'Locked amount')
    if (mutation.payout < 0n) {
      throw badRequest('Payout must not be negative')
    }
    return
  }

  assertPositiveAmount(mutation.amount)
}

export function applyLedgerMutation(
  wallet: WalletState,
  mutation: LedgerMutation,
): WalletMutation {
  assertLedgerMutation(mutation)
  const version = wallet.version + 1

  switch (mutation.type) {
    case 'debit': {
      if (wallet.balance < mutation.amount) {
        throw badRequest('Insufficient balance')
      }
      return {
        balance: wallet.balance - mutation.amount,
        lockedAmount: null,
        lockedBalance: wallet.lockedBalance,
        transactionAmount: mutation.amount,
        type: mutation.type,
        version,
      }
    }
    case 'chargeback': {
      // A chargeback can exceed the available balance: the player already
      // withdrew or wagered the credited funds. That debt is real, but it must
      // be recorded deliberately (the caller raises a risk event) instead of
      // quietly producing a balance that looks like a bug to every reader.
      return {
        balance: wallet.balance - mutation.amount,
        lockedAmount: null,
        lockedBalance: wallet.lockedBalance,
        transactionAmount: mutation.amount,
        type: 'chargeback',
        version,
      }
    }
    case 'credit': {
      return {
        balance: wallet.balance + mutation.amount,
        lockedAmount: null,
        lockedBalance: wallet.lockedBalance,
        transactionAmount: mutation.amount,
        type: mutation.type,
        version,
      }
    }
    case 'lock': {
      if (wallet.balance < mutation.amount) {
        throw badRequest('Insufficient balance')
      }
      return {
        balance: wallet.balance - mutation.amount,
        lockedAmount: null,
        lockedBalance: wallet.lockedBalance + mutation.amount,
        transactionAmount: mutation.amount,
        type: mutation.type,
        version,
      }
    }
    case 'unlock': {
      if (wallet.lockedBalance < mutation.amount) {
        throw badRequest('Insufficient locked balance')
      }
      return {
        balance: wallet.balance + mutation.amount,
        lockedAmount: null,
        lockedBalance: wallet.lockedBalance - mutation.amount,
        transactionAmount: mutation.amount,
        type: mutation.type,
        version,
      }
    }
    case 'settle': {
      if (wallet.lockedBalance < mutation.lockedAmount) {
        throw badRequest('Insufficient locked balance')
      }
      return {
        balance: wallet.balance + mutation.payout,
        lockedAmount: mutation.lockedAmount,
        lockedBalance: wallet.lockedBalance - mutation.lockedAmount,
        transactionAmount: mutation.payout,
        type: mutation.type,
        version,
      }
    }
    default: {
      throw new Error('Unsupported wallet mutation')
    }
  }
}

async function findReplay(
  tx: WalletTransaction,
  input: WalletMutationInput,
  mutation: LedgerMutation,
): Promise<WalletMutationResult | null> {
  if (!input.idempotencyKey) {
    return null
  }

  const existing = await tx.query.walletTransaction.findFirst({
    where: and(
      eq(schema.walletTransaction.walletId, input.walletId),
      eq(schema.walletTransaction.idempotencyKey, input.idempotencyKey),
    ),
  })

  if (!existing) {
    return null
  }

  const wallet = await tx.query.wallet.findFirst({
    columns: { currency: true, userId: true },
    where: eq(schema.wallet.id, input.walletId),
  })

  if (!wallet) {
    throw notFound('Wallet not found')
  }

  const expectedAmount =
    mutation.type === 'settle' ? mutation.payout : mutation.amount
  // A replay must match every field that shapes the balance, including the
  // amount that settlement releases from the locked balance.
  const expectedLockedAmount =
    mutation.type === 'settle' ? mutation.lockedAmount : null
  if (
    existing.amount !== expectedAmount ||
    existing.lockedAmount !== expectedLockedAmount ||
    existing.type !== mutation.type ||
    existing.referenceId !== input.reference.referenceId ||
    existing.referenceType !== input.reference.referenceType
  ) {
    throw conflict('Idempotency key was used for a different mutation')
  }

  return {
    balanceAfter: existing.balanceAfter,
    currency: wallet.currency,
    lockedBalanceAfter: null,
    replayed: true,
    transactionId: existing.id,
    userId: wallet.userId,
    version: existing.version,
  }
}

async function lockWallet(tx: WalletTransaction, walletId: string) {
  const [wallet] = await tx
    .select()
    .from(schema.wallet)
    .where(eq(schema.wallet.id, walletId))
    .for('update')

  if (!wallet) {
    throw notFound('Wallet not found')
  }

  return wallet
}

async function mutate(
  tx: WalletTransaction,
  input: WalletMutationInput,
  mutation: LedgerMutation,
): Promise<WalletMutationResult> {
  assertLedgerMutation(mutation)

  // Lock before checking idempotency so concurrent requests serialize on the
  // wallet row. The replay check must observe the transaction committed by the
  // request that won the lock, rather than racing ahead of it.
  const wallet = await lockWallet(tx, input.walletId)

  if (input.idempotencyKey) {
    const replay = await findReplay(tx, input, mutation)
    if (replay) {
      return replay
    }
  }

  const next = applyLedgerMutation(wallet, mutation)

  try {
    // Keep the wallet update and ledger insert in a savepoint. If an external
    // writer wins the unique idempotency constraint, rolling back this nested
    // transaction prevents a partially-applied balance mutation; the outer
    // transaction remains usable for the replay read below.
    const transaction = await tx.transaction(async (savepoint) => {
      const updated = await savepoint
        .update(schema.wallet)
        .set({
          balance: next.balance,
          lockedBalance: next.lockedBalance,
          version: next.version,
        })
        // Optimistic guard: the row was locked above, so a concurrent writer
        // can only have changed it if locking was bypassed. Refusing to write
        // keeps balances from silently skipping a version.
        .where(
          and(
            eq(schema.wallet.id, input.walletId),
            eq(schema.wallet.version, wallet.version),
          ),
        )
        .returning({ id: schema.wallet.id })

      if (updated.length === 0) {
        throw new Error('Wallet changed while its mutation was pending')
      }

      const [inserted] = await savepoint
        .insert(schema.walletTransaction)
        .values({
          amount: next.transactionAmount,
          balanceAfter: next.balance,
          id: randomUUID(),
          idempotencyKey: input.idempotencyKey,
          lockedAmount: next.lockedAmount,
          referenceId: input.reference.referenceId,
          referenceType: input.reference.referenceType,
          type: next.type,
          version: next.version,
          walletId: input.walletId,
        })
        .returning()

      if (!inserted) {
        throw new Error('Failed to record wallet transaction')
      }
      return inserted
    })

    return {
      balanceAfter: next.balance,
      currency: wallet.currency,
      lockedBalanceAfter: next.lockedBalance,
      replayed: false,
      transactionId: transaction.id,
      userId: wallet.userId,
      version: next.version,
    }
  } catch (error) {
    if (findErrorCode(error) !== '23505' || !input.idempotencyKey) {
      throw error
    }
    const replay = await findReplay(tx, input, mutation)
    if (!replay) {
      throw error
    }
    return replay
  }
}

/**
 * Resolves the wallet balance a replayed request left behind. Betting flows use
 * two ledger entries per bet (debit + optional payout); the last one that exists
 * is the balance the client must see. Callers pass the keys in priority order.
 */
export async function finalBalanceAfter(
  db: Pick<Db, 'query'>,
  walletId: string,
  idempotencyKeys: readonly string[],
) {
  for (const idempotencyKey of idempotencyKeys) {
    const row = await db.query.walletTransaction.findFirst({
      columns: { balanceAfter: true },
      where: and(
        eq(schema.walletTransaction.walletId, walletId),
        eq(schema.walletTransaction.idempotencyKey, idempotencyKey),
      ),
    })
    if (row) {
      return row.balanceAfter
    }
  }
  return null
}

export function debitInTransaction(tx: WalletTransaction, input: DebitInput) {
  return mutate(tx, input, { amount: input.amount, type: 'debit' })
}

export function creditInTransaction(tx: WalletTransaction, input: CreditInput) {
  return mutate(tx, input, { amount: input.amount, type: 'credit' })
}

export function chargebackInTransaction(
  tx: WalletTransaction,
  input: DebitInput,
) {
  return mutate(tx, input, { amount: input.amount, type: 'chargeback' })
}

export function lockInTransaction(tx: WalletTransaction, input: LockInput) {
  return mutate(tx, input, { amount: input.amount, type: 'lock' })
}

export function unlockInTransaction(tx: WalletTransaction, input: UnlockInput) {
  return mutate(tx, input, { amount: input.amount, type: 'unlock' })
}

export function settleLockInTransaction(
  tx: WalletTransaction,
  input: SettleInput,
) {
  return mutate(tx, input, {
    lockedAmount: input.lockedAmount,
    payout: input.payout,
    type: 'settle',
  })
}
