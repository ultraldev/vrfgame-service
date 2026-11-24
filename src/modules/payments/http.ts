import { Readable } from 'node:stream'

import type { FastifyRequest } from 'fastify'

import { domainError, payloadTooLarge } from '@/lib/domain-errors'
import { Failure } from '@/lib/schemas'

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer
  }
}

export function paymentError(message: string, statusCode: number) {
  return domainError(statusCode, message)
}

export const paymentFailures = {
  400: Failure,
  401: Failure,
  403: Failure,
  404: Failure,
  409: Failure,
  500: Failure,
  502: Failure,
  503: Failure,
}

/**
 * Provider callbacks are small JSON documents. Streaming them without a cap let
 * a single request buffer an arbitrary amount of memory before signature
 * verification ever ran.
 */
const MAX_WEBHOOK_BODY_BYTES = 256 * 1024

export async function captureRawBody(
  request: FastifyRequest,
  _reply: unknown,
  payload: NodeJS.ReadableStream,
) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of payload) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_WEBHOOK_BODY_BYTES) {
      throw payloadTooLarge('Payment callback body is too large')
    }
    chunks.push(buffer)
  }
  const rawBody = Buffer.concat(chunks)
  request.rawBody = rawBody
  return Readable.from(rawBody)
}

export function requestHeaders(request: FastifyRequest) {
  const headers: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === 'string' || value === undefined) {
      headers[key.toLowerCase()] = value
    }
  }
  return headers
}
