import * as z from 'zod'

export const Failure = z.object({
  code: z.string().optional(),
  error: z.string(),
  message: z.string(),
  statusCode: z.number().int(),
})

/**
 * The idempotency header every mutating player endpoint requires.
 *
 * Eleven modules declared this exact schema under eleven different names, all
 * with the same bounds, so it lives here once and the module names re-export it.
 */
export const IdempotencyHeaders = z.object({
  'idempotency-key': z.string().trim().min(1).max(128),
})

export const Health = z.object({
  status: z.literal('ok'),
})

export const Ready = z.object({
  checks: z.object({
    database: z.enum(['ok', 'error']),
    redis: z.enum(['ok', 'error']),
  }),
  status: z.enum(['ok', 'error']),
})

/**
 * Response-error presets.
 *
 * Every route declared the same `{ 400: Failure, ... }` map by hand, and the
 * maps had drifted into seven different combinations of the same seven codes.
 * The presets below name the three real cases so a new route picks one instead
 * of re-deriving which statuses its handlers can emit.
 */
const serverFailures = {
  500: Failure,
  503: Failure,
} as const

/** Public endpoint: the request itself can be malformed. */
export const publicFailures = {
  400: Failure,
  ...serverFailures,
} as const

/** Authenticated endpoint: adds the auth codes. */
export const authenticatedFailures = {
  400: Failure,
  401: Failure,
  403: Failure,
  ...serverFailures,
} as const

/** Authenticated endpoint that mutates a named resource. */
export const resourceFailures = {
  400: Failure,
  401: Failure,
  403: Failure,
  404: Failure,
  409: Failure,
  ...serverFailures,
} as const

/** Webhook endpoint: the provider is authenticated by signature, not session. */
export const webhookFailures = {
  400: Failure,
  404: Failure,
  ...serverFailures,
} as const

z.globalRegistry.add(Failure, { id: 'Failure' })
z.globalRegistry.add(Health, { id: 'HealthResponse' })
z.globalRegistry.add(Ready, { id: 'ReadinessResponse' })
