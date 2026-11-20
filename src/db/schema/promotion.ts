import { relations, sql } from 'drizzle-orm'
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { user } from './auth'
import { currency } from './wallet'

export const promotionGrant = pgTable(
  'promotion_grant',
  {
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    currencyCode: text('currency_code')
      .notNull()
      .references(() => currency.code),
    grantType: text('grant_type').notNull(),
    grantedAt: timestamp('granted_at').defaultNow().notNull(),
    id: text('id').primaryKey(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    referenceId: text('reference_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    walletTransactionId: text('wallet_transaction_id'),
  },
  (table) => [
    uniqueIndex('promotion_grant_user_type_reference_idx').on(
      table.userId,
      table.grantType,
      table.referenceId,
    ),
    index('promotion_grant_user_type_granted_idx').on(
      table.userId,
      table.grantType,
      table.grantedAt,
    ),
    index('promotion_grant_type_reference_idx').on(
      table.grantType,
      table.referenceId,
    ),
    check('promotion_grant_amount_check', sql`${table.amount} >= 0`),
    check(
      'promotion_grant_type_check',
      sql`${table.grantType} in ('new_user_deposit_bonus', 'new_user_cashback', 'new_user_leaderboard_bonus', 'wagering_bonus')`,
    ),
  ],
)

export const promotionGrantRelations = relations(promotionGrant, ({ one }) => ({
  currency: one(currency, {
    fields: [promotionGrant.currencyCode],
    references: [currency.code],
  }),
  user: one(user, {
    fields: [promotionGrant.userId],
    references: [user.id],
  }),
}))
