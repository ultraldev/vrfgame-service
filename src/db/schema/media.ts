import { relations, sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { user } from './auth'

export const uploadPurposeValues = ['avatar', 'admin'] as const

export const mediaUpload = pgTable(
  'media_upload',
  {
    attachedAt: timestamp('attached_at'),
    attachedResourceId: text('attached_resource_id'),
    attachedResourceType: text('attached_resource_type'),
    byteSize: integer('byte_size').notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    contentType: text('content_type').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    height: integer('height').notNull(),
    id: text('id').primaryKey(),
    purpose: text('purpose').notNull(),
    status: text('status').default('ready').notNull(),
    storageKey: text('storage_key').notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    userId: text('user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    width: integer('width').notNull(),
  },
  (table) => [
    uniqueIndex('media_upload_storage_key_idx').on(table.storageKey),
    index('media_upload_user_created_idx').on(table.userId, table.createdAt),
    index('media_upload_purpose_status_idx').on(table.purpose, table.status),
    index('media_upload_attached_resource_idx').on(
      table.attachedResourceType,
      table.attachedResourceId,
    ),
    check(
      'media_upload_purpose_check',
      sql`${table.purpose} in ('avatar', 'admin')`,
    ),
    check(
      'media_upload_status_check',
      sql`${table.status} in ('ready', 'attached', 'detached', 'deleting')`,
    ),
    check('media_upload_byte_size_check', sql`${table.byteSize} > 0`),
    check('media_upload_width_check', sql`${table.width} > 0`),
    check('media_upload_height_check', sql`${table.height} > 0`),
    check(
      'media_upload_checksum_check',
      sql`${table.checksumSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
)

export const mediaUploadRelations = relations(mediaUpload, ({ one }) => ({
  user: one(user, {
    fields: [mediaUpload.userId],
    references: [user.id],
  }),
}))
