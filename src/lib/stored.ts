import type * as z from 'zod'

/**
 * Reading a `jsonb` column back into a typed value.
 *
 * Rows validate at the boundary where they are written, but the column type in
 * `db/schema` is `Record<string, unknown>`-shaped and historical rows can drift
 * (a field added or renamed by a later release). Parsing on read is therefore
 * necessary — but a bare `Schema.parse(row.result)` throws `ZodError`, which has
 * no `statusCode`, so the error plugin turns it into a generic 500 and logs the
 * whole schema tree.
 *
 * A corrupt stored row is not a server fault: the request itself is fine and the
 * player can be told to contact support, while the log only needs to identify
 * which row is broken. `StoredDataError` carries that context and maps to 409.
 */
export class StoredDataError extends Error {
  readonly code = 'stored_data_invalid'
  readonly reference: string
  readonly source: string
  readonly statusCode = 409

  constructor(source: string, reference: string, cause: unknown) {
    super(`Stored ${source} data is not readable (${reference})`)
    this.source = source
    this.reference = reference
    this.name = 'StoredDataError'
    this.cause = cause
  }
}

/**
 * Parses a stored `jsonb` value, converting a schema mismatch into a domain
 * error that names the offending row instead of surfacing a raw `ZodError`.
 */
export function parseStored<T>(
  schema: z.ZodType<T>,
  value: unknown,
  source: string,
  reference: string,
): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new StoredDataError(source, reference, parsed.error)
  }
  return parsed.data
}
