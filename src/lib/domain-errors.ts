export interface DomainErrorOptions {
  cause?: unknown
  code?: string
}

export function domainError(
  statusCode: number,
  message: string,
  options: DomainErrorOptions = {},
) {
  const error = new Error(
    message,
    options.cause === undefined ? undefined : { cause: options.cause },
  )
  return Object.assign(error, {
    expose: true,
    statusCode,
    ...(options.code === undefined ? {} : { code: options.code }),
  })
}

export function badRequest(message: string, options?: DomainErrorOptions) {
  return domainError(400, message, options)
}

export function unauthorized(message: string, options?: DomainErrorOptions) {
  return domainError(401, message, options)
}

export function forbidden(message: string, options?: DomainErrorOptions) {
  return domainError(403, message, options)
}

export function notFound(message: string, options?: DomainErrorOptions) {
  return domainError(404, message, options)
}

export function conflict(message: string, options?: DomainErrorOptions) {
  return domainError(409, message, options)
}

export function payloadTooLarge(message: string, options?: DomainErrorOptions) {
  return domainError(413, message, options)
}

export function unsupportedMediaType(
  message: string,
  options?: DomainErrorOptions,
) {
  return domainError(415, message, options)
}

export function unprocessableEntity(
  message: string,
  options?: DomainErrorOptions,
) {
  return domainError(422, message, options)
}

export function failedDependency(
  message: string,
  options?: DomainErrorOptions,
) {
  return domainError(424, message, options)
}

export function serviceUnavailable(
  message: string,
  options?: DomainErrorOptions,
) {
  return domainError(503, message, options)
}
