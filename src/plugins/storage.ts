import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

import type { AppConfig } from '@/lib/config'
import { serviceUnavailable } from '@/lib/domain-errors'

export interface PutObjectInput {
  body: Uint8Array
  cacheControl?: string
  contentType: string
  key: string
}

export interface Storage {
  readonly available: boolean
  deleteObject: (key: string) => Promise<void>
  publicUrl: (key: string) => string
  putObject: (input: PutObjectInput) => Promise<void>
}

declare module 'fastify' {
  interface FastifyInstance {
    storage: Storage
  }
}

const DEFAULT_CACHE_CONTROL = 'public, max-age=31536000, immutable'

function r2Endpoint(accountId: string) {
  return `https://${accountId}.r2.cloudflarestorage.com`
}

function storage(fastify: FastifyInstance, config: AppConfig) {
  const settings = config.objectStorage

  if (!settings) {
    fastify.decorate('storage', {
      available: false,
      deleteObject() {
        return Promise.reject(
          serviceUnavailable('Object storage is not configured'),
        )
      },
      publicUrl() {
        throw serviceUnavailable('Object storage is not configured')
      },
      putObject() {
        return Promise.reject(
          serviceUnavailable('Object storage is not configured'),
        )
      },
    })
    return
  }

  const client = new S3Client({
    credentials: {
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey,
    },
    endpoint: r2Endpoint(settings.accountId),
    region: 'auto',
  })
  const bucket = settings.bucket
  const publicBase = settings.publicUrl.replace(/\/+$/u, '')

  fastify.decorate('storage', {
    available: true,
    async deleteObject(key) {
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      )
    },
    publicUrl(key) {
      const encodedKey = key
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/')
      return `${publicBase}/${encodedKey}`
    },
    async putObject(input) {
      await client.send(
        new PutObjectCommand({
          Body: input.body,
          Bucket: bucket,
          CacheControl: input.cacheControl ?? DEFAULT_CACHE_CONTROL,
          ContentType: input.contentType,
          Key: input.key,
        }),
      )
    },
  })

  fastify.addHook('onClose', () => {
    client.destroy()
  })
}

export default fp(storage, { name: 'storage' })
