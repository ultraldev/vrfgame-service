import http from 'node:http'

import { hasZodFastifySchemaValidationErrors } from '@fastify/type-provider-zod'
import type {
  FastifyError,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify'
import fp from 'fastify-plugin'

import { PUBLIC_ERROR_CODE_SET } from '@/lib/error-codes'
import { errorMessage, errorStatusCode } from '@/lib/errors'
import { StoredDataError } from '@/lib/stored'

const databaseErrors: Record<
  string,
  { statusCode: number; message: string; retryAfter?: boolean }
> = {
  '23503': {
    message: 'Operation conflicts with related data',
    statusCode: 409,
  },
  '23505': { message: 'Resource already exists', statusCode: 409 },
  '23514': { message: 'Data violates a database constraint', statusCode: 400 },
  '40001': {
    message: 'Database operation should be retried',
    retryAfter: true,
    statusCode: 503,
  },
  '40P01': {
    message: 'Database operation should be retried',
    retryAfter: true,
    statusCode: 503,
  },
  '55P03': {
    message: 'Database operation should be retried',
    retryAfter: true,
    statusCode: 503,
  },
}

function notFoundHandler(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(404).send({
    error: 'Not Found',
    message: 'Not Found',
    statusCode: 404,
  })
}

/** Walks the `cause` chain for a PostgreSQL error code we map to a response. */
function mappedDatabaseError(error: unknown) {
  let current: unknown = error
  const visited = new Set<unknown>()
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current)
    if ('code' in current && typeof current.code === 'string') {
      return databaseErrors[current.code]
    }
    current = 'cause' in current ? current.cause : null
  }
}

function replyStoredDataError(
  error: StoredDataError,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  request.log.error(
    { err: error.cause, reference: error.reference, source: error.source },
    'Stored data failed schema validation',
  )
  return reply.code(error.statusCode).send({
    error: http.STATUS_CODES[error.statusCode] ?? 'Conflict',
    message: error.message,
    statusCode: error.statusCode,
  })
}

/**
 * Errors that are safe to surface. `@fastify/sensible`/`http-errors` instances
 * are constructed by application code on purpose, and the audit/validation
 * helpers mark their own errors with `expose: true`.
 */
function isExposedError(error: unknown) {
  return (
    !!error &&
    typeof error === 'object' &&
    'expose' in error &&
    error.expose === true
  )
}

function handleError(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (hasZodFastifySchemaValidationErrors(error)) {
    return reply.code(400).send({
      error: 'Bad Request',
      message: 'Request validation failed',
      statusCode: 400,
    })
  }

  // A corrupt stored jsonb row is a data-integrity problem, not a server fault:
  // it is answered with 409 so clients do not retry, but it must be logged as an
  // error because it means a row no longer matches its writer's schema.
  if (error instanceof StoredDataError) {
    return replyStoredDataError(error, request, reply)
  }

  const databaseError = mappedDatabaseError(error)

  if (databaseError) {
    if (databaseError.retryAfter) {
      reply.header('Retry-After', '1')
    }
    return reply.code(databaseError.statusCode).send({
      error: http.STATUS_CODES[databaseError.statusCode] ?? 'Error',
      message: databaseError.message,
      statusCode: databaseError.statusCode,
    })
  }

  const statusCode = errorStatusCode(error)
  const code =
    statusCode < 500 && error.code && PUBLIC_ERROR_CODE_SET.has(error.code)
      ? error.code
      : undefined
  if (statusCode >= 500) {
    request.log.error({ err: error }, 'Request failed')
  }

  // Only errors that deliberately opt in may carry their own message to the
  // client. A status code alone is not a license to publish whatever an
  // arbitrary dependency put in `error.message`.
  return reply.code(statusCode).send({
    ...(code ? { code } : {}),
    error: http.STATUS_CODES[statusCode] ?? 'Error',
    message:
      statusCode >= 500 || !isExposedError(error)
        ? (http.STATUS_CODES[statusCode] ?? 'Error')
        : errorMessage(error),
    statusCode,
  })
}

function errors(fastify: FastifyInstance, _options: unknown) {
  fastify.setNotFoundHandler(notFoundHandler)
  fastify.setErrorHandler(handleError)
}

export default fp(errors, { name: 'errors' })
