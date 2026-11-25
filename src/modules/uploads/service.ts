import { randomUUID } from 'node:crypto'

import { and, asc, eq, inArray, lt, or } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import {
  conflict,
  failedDependency,
  forbidden,
  notFound,
  serviceUnavailable,
} from '@/lib/domain-errors'
import type { Storage } from '@/plugins/storage'

import { processUploadImage } from './image'
import type { UploadPurpose } from './policy'
import { UPLOAD_POLICIES, isUploadPurpose } from './policy'
import type { UploadResponse } from './schema'

interface UploadUser {
  id: string
  role?: string | null
}

function canAccessUpload(
  uploadUser: UploadUser,
  upload: typeof schema.mediaUpload.$inferSelect,
) {
  return uploadUser.role === 'admin' || upload.userId === uploadUser.id
}

type ClaimDatabase = Pick<Db, 'select' | 'update'>

interface ClaimUploadInput {
  purpose: UploadPurpose
  resourceId: string
  resourceType: string
  uploadId: string
  userId?: string
}

/**
 * Claims a ready upload inside the caller's transaction. The row lock prevents
 * two resources from attaching the same object concurrently.
 */
export async function claimUploadInTransaction(
  db: ClaimDatabase,
  storage: Pick<Storage, 'publicUrl'>,
  input: ClaimUploadInput,
) {
  const filters = [
    eq(schema.mediaUpload.id, input.uploadId),
    eq(schema.mediaUpload.purpose, input.purpose),
  ]
  if (input.userId) {
    filters.push(eq(schema.mediaUpload.userId, input.userId))
  }

  const [upload] = await db
    .select()
    .from(schema.mediaUpload)
    .where(and(...filters))
    .for('update')
  if (!upload) {
    throw notFound('Upload not found')
  }
  if (upload.status !== 'ready') {
    throw conflict('Upload is already attached')
  }

  await db
    .update(schema.mediaUpload)
    .set({
      attachedAt: new Date(),
      attachedResourceId: input.resourceId,
      attachedResourceType: input.resourceType,
      status: 'attached',
    })
    .where(eq(schema.mediaUpload.id, upload.id))

  return {
    upload,
    url: storage.publicUrl(upload.storageKey),
  }
}

const UPLOAD_CLEANUP_TTL_MS = 24 * 60 * 60 * 1000
const UPLOAD_CLEANUP_BATCH_SIZE = 50

export async function cleanupExpiredUploads(
  db: Pick<Db, 'delete' | 'select' | 'update'>,
  storage: Storage,
  logger: Pick<FastifyBaseLogger, 'warn'>,
  now = new Date(),
  batchSize = UPLOAD_CLEANUP_BATCH_SIZE,
) {
  if (!storage.available) {
    return { deleted: 0, failed: 0 }
  }

  const cutoff = new Date(now.getTime() - UPLOAD_CLEANUP_TTL_MS)
  const candidates = await db
    .select({
      id: schema.mediaUpload.id,
      status: schema.mediaUpload.status,
      storageKey: schema.mediaUpload.storageKey,
    })
    .from(schema.mediaUpload)
    .where(
      or(
        eq(schema.mediaUpload.status, 'deleting'),
        and(
          inArray(schema.mediaUpload.status, ['ready', 'detached']),
          lt(schema.mediaUpload.updatedAt, cutoff),
        ),
      ),
    )
    .orderBy(asc(schema.mediaUpload.updatedAt))
    .limit(batchSize)

  let deleted = 0
  let failed = 0
  for (const candidate of candidates) {
    let storageKey: string | undefined
    if (candidate.status === 'deleting') {
      storageKey = candidate.storageKey
    } else {
      const [claimed] = await db
        .update(schema.mediaUpload)
        .set({ status: 'deleting' })
        .where(
          and(
            eq(schema.mediaUpload.id, candidate.id),
            inArray(schema.mediaUpload.status, ['ready', 'detached']),
            lt(schema.mediaUpload.updatedAt, cutoff),
          ),
        )
        .returning({ storageKey: schema.mediaUpload.storageKey })
      storageKey = claimed?.storageKey
    }
    if (!storageKey) {
      continue
    }

    try {
      await storage.deleteObject(storageKey)
      const [removed] = await db
        .delete(schema.mediaUpload)
        .where(
          and(
            eq(schema.mediaUpload.id, candidate.id),
            eq(schema.mediaUpload.status, 'deleting'),
          ),
        )
        .returning({ id: schema.mediaUpload.id })
      if (removed) {
        deleted += 1
      }
    } catch (error) {
      failed += 1
      logger.warn(
        { err: error, uploadId: candidate.id },
        'Failed to clean up upload',
      )
    }
  }
  return { deleted, failed }
}

export async function detachUploadsForResources(
  db: Pick<Db, 'update'>,
  resourceType: string,
  resourceIds: string[],
) {
  if (resourceIds.length === 0) {
    return
  }
  await db
    .update(schema.mediaUpload)
    .set({
      attachedAt: null,
      attachedResourceId: null,
      attachedResourceType: null,
      status: 'detached',
    })
    .where(
      and(
        eq(schema.mediaUpload.status, 'attached'),
        eq(schema.mediaUpload.attachedResourceType, resourceType),
        inArray(schema.mediaUpload.attachedResourceId, resourceIds),
      ),
    )
}

function purpose(value: string): UploadPurpose {
  if (!isUploadPurpose(value)) {
    throw failedDependency('Upload has an invalid purpose')
  }
  return value
}

async function findAccessibleUpload(
  db: Pick<Db, 'query'>,
  user: UploadUser,
  uploadId: string,
) {
  const upload = await db.query.mediaUpload.findFirst({
    where: eq(schema.mediaUpload.id, uploadId),
  })
  if (!upload || !canAccessUpload(user, upload)) {
    throw notFound('Upload not found')
  }
  return upload
}

export function uploadResponse(
  storage: Pick<Storage, 'publicUrl'>,
  upload: typeof schema.mediaUpload.$inferSelect,
): UploadResponse {
  let status: UploadResponse['status'] = 'ready'
  if (upload.status === 'attached') {
    status = 'attached'
  } else if (upload.status === 'detached') {
    status = 'detached'
  } else if (upload.status === 'deleting') {
    status = 'deleting'
  }
  return {
    contentType: 'image/webp',
    createdAt: upload.createdAt.toISOString(),
    height: upload.height,
    id: upload.id,
    purpose: purpose(upload.purpose),
    size: upload.byteSize,
    status,
    url: storage.publicUrl(upload.storageKey),
    width: upload.width,
  }
}

export async function createUpload(
  db: Db,
  storage: Storage,
  logger: Pick<FastifyBaseLogger, 'warn'>,
  user: UploadUser,
  uploadPurpose: UploadPurpose,
  buffer: Buffer,
) {
  const policy = UPLOAD_POLICIES[uploadPurpose]
  if (policy.adminOnly && user.role !== 'admin') {
    throw forbidden('Insufficient permissions')
  }

  const image = await processUploadImage(buffer, uploadPurpose)
  if (!storage.available) {
    throw serviceUnavailable('Object storage is not configured')
  }
  const id = randomUUID()
  const storageKey = `media/${policy.objectPrefix}/${id}.webp`

  await storage.putObject({
    body: image.body,
    contentType: image.contentType,
    key: storageKey,
  })

  try {
    const [created] = await db
      .insert(schema.mediaUpload)
      .values({
        byteSize: image.size,
        checksumSha256: image.checksumSha256,
        contentType: image.contentType,
        height: image.height,
        id,
        purpose: uploadPurpose,
        status: 'ready',
        storageKey,
        userId: user.id,
        width: image.width,
      })
      .returning()
    if (!created) {
      throw failedDependency('Failed to create upload record')
    }
    return uploadResponse(storage, created)
  } catch (error) {
    try {
      await storage.deleteObject(storageKey)
    } catch (cleanupError) {
      logger.warn(
        { cleanupError, storageKey },
        'Failed to delete upload after database failure',
      )
    }
    throw error
  }
}

export async function getUpload(
  db: Pick<Db, 'query'>,
  storage: Pick<Storage, 'publicUrl'>,
  user: UploadUser,
  uploadId: string,
) {
  return uploadResponse(storage, await findAccessibleUpload(db, user, uploadId))
}

export async function deleteUpload(
  db: Db,
  storage: Storage,
  user: UploadUser,
  uploadId: string,
) {
  const upload = await findAccessibleUpload(db, user, uploadId)
  if (upload.status === 'attached') {
    throw conflict('Attached uploads cannot be deleted')
  }
  if (!storage.available) {
    throw serviceUnavailable('Object storage is not configured')
  }

  await storage.deleteObject(upload.storageKey)
  await db.delete(schema.mediaUpload).where(eq(schema.mediaUpload.id, uploadId))
}
