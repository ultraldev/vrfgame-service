import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { badRequest, conflict, notFound } from '@/lib/domain-errors'
import { detachUploadsForResources } from '@/modules/uploads/service'
import type { Storage } from '@/plugins/storage'

export async function getUserPreferences(db: Db, userId: string) {
  const user = await db.query.user.findFirst({
    columns: { currency: true },
    where: eq(schema.user.id, userId),
  })
  if (!user) {
    throw notFound('User not found')
  }
  return { currency: user.currency }
}

export async function updateUserPreferences(
  db: Db,
  userId: string,
  input: { currency: string },
) {
  const code = input.currency.trim().toUpperCase()
  const active = await db.query.currency.findFirst({
    columns: { code: true },
    where: and(
      eq(schema.currency.code, code),
      eq(schema.currency.enabled, true),
    ),
  })
  if (!active) {
    throw badRequest('Selected currency is unavailable')
  }

  const [updated] = await db
    .update(schema.user)
    .set({ currency: active.code, updatedAt: new Date() })
    .where(eq(schema.user.id, userId))
    .returning({ currency: schema.user.currency })
  if (!updated) {
    throw notFound('User not found')
  }
  return { currency: updated.currency }
}

export async function updateUserAvatar(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  userId: string,
  uploadId: string,
) {
  const upload = await db.query.mediaUpload.findFirst({
    where: and(
      eq(schema.mediaUpload.id, uploadId),
      eq(schema.mediaUpload.userId, userId),
      eq(schema.mediaUpload.purpose, 'avatar'),
    ),
  })
  if (!upload) {
    throw notFound('Avatar upload not found')
  }

  const image = storage.publicUrl(upload.storageKey)
  if (upload.status === 'attached') {
    const current = await db.query.user.findFirst({
      columns: { image: true },
      where: eq(schema.user.id, userId),
    })
    if (current?.image === image) {
      return { image, uploadId }
    }
    throw conflict('Avatar upload is already attached')
  }

  return db.transaction(async (tx) => {
    await detachUploadsForResources(tx, 'user_avatar', [userId])
    const [claimed] = await tx
      .update(schema.mediaUpload)
      .set({
        attachedAt: new Date(),
        attachedResourceId: userId,
        attachedResourceType: 'user_avatar',
        status: 'attached',
      })
      .where(
        and(
          eq(schema.mediaUpload.id, uploadId),
          eq(schema.mediaUpload.userId, userId),
          eq(schema.mediaUpload.purpose, 'avatar'),
          eq(schema.mediaUpload.status, 'ready'),
        ),
      )
      .returning({ id: schema.mediaUpload.id })
    if (!claimed) {
      throw conflict('Avatar upload is already attached')
    }

    const [updated] = await tx
      .update(schema.user)
      .set({ image, updatedAt: new Date() })
      .where(eq(schema.user.id, userId))
      .returning({ image: schema.user.image })
    if (!updated) {
      throw notFound('User not found')
    }
    return { image, uploadId }
  })
}
