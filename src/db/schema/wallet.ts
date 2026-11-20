import { relations, sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { user } from './auth'

export const currency = pgTable(
  'currency',
  {
    archivedAt: timestamp('archived_at'),
    bettingEnabled: boolean('betting_enabled').default(false).notNull(),
    code: text('code').primaryKey(),
    decimals: integer('decimals').notNull(),
    enabled: boolean('enabled').default(false).notNull(),
    locale: text('locale').notNull(),
    symbol: text('symbol').notNull(),
    type: text('type').notNull(),
    walletEnabled: boolean('wallet_enabled').default(true).notNull(),
  },
  (table) => [
    index('currency_enabled_idx').on(table.enabled),
    check(
      'currency_code_format_check',
      sql`${table.code} ~ '^[A-Z0-9]{2,10}$'`,
    ),
    check(
      'currency_decimals_check',
      sql`${table.decimals} >= 0 and ${table.decimals} <= 18`,
    ),
    check(
      'currency_locale_nonempty_check',
      sql`length(trim(${table.locale})) > 0`,
    ),
    check(
      'currency_symbol_nonempty_check',
      sql`length(trim(${table.symbol})) > 0`,
    ),
    check('currency_type_check', sql`${table.type} in ('fiat', 'crypto')`),
  ],
)

export const wallet = pgTable(
  'wallet',
  {
    balance: bigint('balance', { mode: 'bigint' }).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    currency: text('currency')
      .notNull()
      .references(() => currency.code),
    id: text('id').primaryKey(),
    lockedBalance: bigint('locked_balance', { mode: 'bigint' }).notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    version: integer('version').default(0).notNull(),
  },
  (table) => [
    uniqueIndex('wallet_user_currency_idx').on(table.userId, table.currency),
    uniqueIndex('wallet_id_currency_idx').on(table.id, table.currency),
    index('wallet_currency_idx').on(table.currency),
    // A chargeback may intentionally leave a wallet in debt (the player
    // already withdrew or wagered the credited funds), so the wallet row cannot
    // be constrained to a non-negative balance. The ledger enforces it for
    // every mutation except `deposit_refund` instead.
    check(
      'wallet_locked_balance_nonnegative_check',
      sql`${table.lockedBalance} >= 0`,
    ),
    check('wallet_version_nonnegative_check', sql`${table.version} >= 0`),
  ],
)

export const walletTransaction = pgTable(
  'wallet_transaction',
  {
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    balanceAfter: bigint('balance_after', { mode: 'bigint' }).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key'),
    /**
     * Locked amount consumed by a `settle` entry. It is part of the ledger
     * state, so an idempotent replay can prove the same settlement was retried
     * instead of only comparing the payout.
     */
    lockedAmount: bigint('locked_amount', { mode: 'bigint' }),
    referenceId: text('reference_id').notNull(),
    referenceType: text('reference_type').notNull(),
    type: text('type').notNull(),
    version: integer('version').default(0).notNull(),
    walletId: text('wallet_id')
      .notNull()
      .references(() => wallet.id, { onDelete: 'cascade' }),
  },
  (table) => [
    check(
      'wallet_transaction_type_check',
      sql`${table.type} in ('debit', 'credit', 'lock', 'unlock', 'settle', 'chargeback')`,
    ),
    // `settle` is the only mutation that may carry a zero amount: a losing bet
    // settles its lock and pays out nothing. Everything else moves funds.
    check(
      'wallet_transaction_amount_check',
      sql`(${table.type} = 'settle' and ${table.amount} >= 0) or (${table.type} <> 'settle' and ${table.amount} > 0)`,
    ),
    // `settle` rows written before this column existed have no locked amount,
    // so the constraint enforces the new invariant without invalidating
    // historical settlements.
    check(
      'wallet_transaction_locked_amount_check',
      sql`${table.lockedAmount} is null or ${table.lockedAmount} > 0`,
    ),
    check(
      'wallet_transaction_locked_amount_type_check',
      sql`${table.type} = 'settle' or ${table.lockedAmount} is null`,
    ),
    // A chargeback may overdraw the wallet on purpose, nothing else may.
    check(
      'wallet_transaction_balance_after_check',
      sql`${table.balanceAfter} >= 0 or ${table.referenceType} = 'deposit_refund'`,
    ),
    check(
      'wallet_transaction_version_nonnegative_check',
      sql`${table.version} >= 0`,
    ),
    index('wallet_transaction_wallet_created_id_idx').on(
      table.walletId,
      table.createdAt,
      table.id,
    ),
    uniqueIndex('wallet_transaction_idempotency_idx').on(
      table.walletId,
      table.idempotencyKey,
    ),
    index('wallet_transaction_ref_created_idx').on(
      table.referenceType,
      table.createdAt,
    ),
  ],
)

export const walletRelations = relations(wallet, ({ many, one }) => ({
  currency: one(currency, {
    fields: [wallet.currency],
    references: [currency.code],
  }),
  transactions: many(walletTransaction),
  user: one(user, {
    fields: [wallet.userId],
    references: [user.id],
  }),
}))

export const walletTransactionRelations = relations(
  walletTransaction,
  ({ one }) => ({
    wallet: one(wallet, {
      fields: [walletTransaction.walletId],
      references: [wallet.id],
    }),
  }),
)
