import { sql } from 'drizzle-orm'

import type { Db } from '@/db'

type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Every advisory-lock namespace lives here so that call sites that must
 * exclude each other use the exact same key. Two services that take different
 * keys do not serialize against each other even when they touch the same rows.
 */
export const LOCK_KEYS = {
  adminRoles: 'admin:roles',
  caseBatch: (userId: string, idempotencyKey: string) =>
    `case-batch:${userId}:${idempotencyKey}`,
  caseFairness: (userId: string) => `case-fairness:${userId}`,
  crashBet: (userId: string, roundId: string) =>
    `crash-bet:${userId}:${roundId}`,
  crashRound: (roundId: string) => `crash-round:${roundId}`,
  cryptoDepositOrders: (userId: string, currency: string) =>
    `deposit-orders:${userId}:${currency}`,
  depositLimit: (userId: string, currency: string) =>
    `risk:deposit-limit:${userId}:${currency}`,
  /** Serializes writes to a user's risk exclusions against bet admission. */
  exclusions: (userId: string) => `risk:exclusions:${userId}`,
  fairness: (userId: string, gameId: string) => `fairness:${userId}:${gameId}`,
  hilo: (userId: string) => `hilo:${userId}`,
  mines: (userId: string) => `mines:${userId}`,
  rankingPeriod: (periodType: string, bucketDate: string) =>
    `ranking-period:${periodType}:${bucketDate}`,
  risk: (userId: string, currency: string) => `risk:${userId}:${currency}`,
  withdrawLimit: (userId: string, currency: string) =>
    `risk:withdraw-limit:${userId}:${currency}`,
  withdrawWagering: (userId: string) => `risk:withdraw-wagering:${userId}`,
} as const

/**
 * Takes a transaction-scoped PostgreSQL advisory lock. The lock is released
 * automatically when the surrounding transaction commits or rolls back.
 */
export async function advisoryLock(
  tx: Pick<Transaction, 'execute'>,
  key: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
  )
}
