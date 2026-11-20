import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core'

import { user } from './auth'

export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    action: text('action').notNull(),
    actorUserId: text('actor_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    id: text('id').primaryKey(),
    ipAddress: text('ip_address'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestId: text('request_id'),
    resourceId: text('resource_id'),
    resourceType: text('resource_type'),
    statusCode: integer('status_code').notNull(),
    userAgent: text('user_agent'),
  },
  (table) => [
    index('admin_audit_log_created_idx').on(table.createdAt),
    index('admin_audit_log_actor_created_idx').on(
      table.actorUserId,
      table.createdAt,
    ),
    index('admin_audit_log_resource_created_idx').on(
      table.resourceType,
      table.resourceId,
      table.createdAt,
    ),
  ],
)
