import multipart from '@fastify/multipart'
import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance, FastifyPluginOptions } from 'fastify'
import * as z from 'zod'

import { API_PREFIX } from '@/lib/api'
import { badRequest, payloadTooLarge } from '@/lib/domain-errors'
import { Failure } from '@/lib/schemas'

import { Upload, UploadParams, UploadQuery } from './schema'
import { createUpload, deleteUpload, getUpload } from './service'

const PREFIX = `${API_PREFIX}/uploads`
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
const UPLOAD_RATE_LIMIT = {
  max: 10,
  timeWindow: 60_000,
}
const uploadFailures = {
  400: Failure,
  401: Failure,
  403: Failure,
  404: Failure,
  409: Failure,
  413: Failure,
  415: Failure,
  422: Failure,
  500: Failure,
  503: Failure,
}

function mapMultipartError(fastify: FastifyInstance, error: unknown) {
  const multipartErrors = fastify.multipartErrors
  if (error instanceof multipartErrors.RequestFileTooLargeError) {
    return payloadTooLarge('Uploaded file is too large')
  }
  if (
    error instanceof multipartErrors.FilesLimitError ||
    error instanceof multipartErrors.PartsLimitError ||
    error instanceof multipartErrors.FieldsLimitError
  ) {
    return badRequest('Exactly one file is required')
  }
  return error
}

async function routes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  await fastify.register(multipart, {
    limits: {
      fields: 0,
      fileSize: MAX_UPLOAD_BYTES,
      files: 1,
      parts: 1,
    },
    throwFileSizeLimit: true,
  })
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    config: { rateLimit: UPLOAD_RATE_LIMIT },
    handler: async (request, reply) => {
      const { user } = fastify.auth.session(request)
      let file
      try {
        file = await request.file()
      } catch (error) {
        throw mapMultipartError(fastify, error)
      }
      if (!file || file.fieldname !== 'file') {
        throw badRequest('A multipart file field named "file" is required')
      }

      let buffer: Buffer
      try {
        buffer = await file.toBuffer()
      } catch (error) {
        throw mapMultipartError(fastify, error)
      }
      if (file.file.truncated) {
        throw payloadTooLarge('Uploaded file is too large')
      }

      const upload = await createUpload(
        fastify.db,
        fastify.storage,
        request.log,
        user,
        request.query.purpose,
        buffer,
      )
      return reply.code(201).send(upload)
    },
    method: 'POST',
    preHandler: fastify.auth.required,
    schema: {
      consumes: ['multipart/form-data'],
      operationId: 'createUpload',
      querystring: UploadQuery,
      response: { 201: Upload, ...uploadFailures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return getUpload(
        fastify.db,
        fastify.storage,
        user,
        request.params.uploadId,
      )
    },
    method: 'GET',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'getUpload',
      params: UploadParams,
      response: { 200: Upload, ...uploadFailures },
    },
    url: `${PREFIX}/:uploadId`,
  })

  app.route({
    handler: async (request, reply) => {
      const { user } = fastify.auth.session(request)
      await deleteUpload(
        fastify.db,
        fastify.storage,
        user,
        request.params.uploadId,
      )
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: fastify.auth.required,
    schema: {
      operationId: 'deleteUpload',
      params: UploadParams,
      response: { 204: z.void(), ...uploadFailures },
    },
    url: `${PREFIX}/:uploadId`,
  })
}

export default routes
