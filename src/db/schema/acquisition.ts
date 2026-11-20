import { relations } from 'drizzle-orm'
import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core'

import { user } from './auth'

export const acquisitionChannel = pgTable('acquisition_channel', {
  createdAt: timestamp('created_at').defaultNow().notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
})

export const userAttribution = pgTable(
  'user_attribution',
  {
    attributedAt: timestamp('attributed_at').defaultNow().notNull(),
    capturedAt: timestamp('captured_at').notNull(),
    channelId: text('channel_id')
      .notNull()
      .references(() => acquisitionChannel.id),
    fbc: text('fbc'),
    fbp: text('fbp'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [index('user_attribution_channel_id_idx').on(table.channelId)],
)

export const acquisitionChannelRelations = relations(
  acquisitionChannel,
  ({ many }) => ({
    attributions: many(userAttribution),
  }),
)

export const userAttributionRelations = relations(
  userAttribution,
  ({ one }) => ({
    channel: one(acquisitionChannel, {
      fields: [userAttribution.channelId],
      references: [acquisitionChannel.id],
    }),
    user: one(user, {
      fields: [userAttribution.userId],
      references: [user.id],
    }),
  }),
)
