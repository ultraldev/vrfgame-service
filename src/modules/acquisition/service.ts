import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { badRequest } from '@/lib/domain-errors'

import { acquisitionFromHeaders } from './util'
import type { AcquisitionTouch } from './util'

function enabledChannel(db: Db, channelId: string) {
  return db.query.acquisitionChannel.findFirst({
    columns: { id: true },
    where: and(
      eq(schema.acquisitionChannel.id, channelId),
      eq(schema.acquisitionChannel.enabled, true),
    ),
  })
}

export async function resolveAcquisitionTouch(
  db: Db,
  existingCookie: string | undefined,
  input: AcquisitionTouch,
) {
  const existing = acquisitionFromHeaders({ cookie: existingCookie })
  if (existing && (await enabledChannel(db, existing.channelId))) {
    return existing
  }
  if (!(await enabledChannel(db, input.channelId))) {
    throw badRequest('Unknown acquisition channel')
  }
  return input
}

export async function attributeUserFromCookie(
  db: Db,
  userId: string,
  cookie: string | undefined,
) {
  const touch = acquisitionFromHeaders({ cookie })
  if (!touch || !(await enabledChannel(db, touch.channelId))) {
    return
  }
  await db
    .insert(schema.userAttribution)
    .values({
      attributedAt: new Date(),
      capturedAt: new Date(),
      channelId: touch.channelId,
      fbc: touch.fbc,
      fbp: touch.fbp,
      metadata: { source: 'cookie' },
      userId,
    })
    .onConflictDoNothing({ target: schema.userAttribution.userId })
}
