import * as z from 'zod'

import { badRequest } from '@/lib/domain-errors'

const CURSOR_MAX_LENGTH = 512
const CURSOR_PATTERN = /^[A-Za-z0-9_-]+$/u

const CursorPayload = z.strictObject({
  createdAt: z.iso.datetime(),
  id: z.string().min(1).max(256),
  version: z.literal(1),
})

export interface KeysetCursor {
  createdAt: string
  id: string
}

function invalidCursor() {
  return badRequest('Invalid cursor')
}

export function encodeCursor(cursor: KeysetCursor) {
  return Buffer.from(
    JSON.stringify({
      createdAt: cursor.createdAt,
      id: cursor.id,
      version: 1,
    }),
  ).toString('base64url')
}

export function decodeCursor(value: string) {
  if (value.length > CURSOR_MAX_LENGTH || !CURSOR_PATTERN.test(value)) {
    throw invalidCursor()
  }

  let payload: unknown

  try {
    payload = JSON.parse(Buffer.from(value, 'base64url').toString('utf-8'))
  } catch {
    throw invalidCursor()
  }

  const parsed = CursorPayload.safeParse(payload)
  if (!parsed.success) {
    throw invalidCursor()
  }

  return {
    createdAt: new Date(parsed.data.createdAt).toISOString(),
    id: parsed.data.id,
  }
}

/**
 * Keyset cursor page helpers. Every list endpoint used to repeat the same
 * three-line condition + tail computation; keeping it in one place makes the
 * `(createdAt, id)` ordering contract identical everywhere.
 */
export interface CursorPage<T> {
  items: T[]
  nextCursor: string | null
}

/**
 * Computes the cursor for the next page from a `limit + 1` result set.
 */
export function pageFromRows<T extends { createdAt: Date; id: string }>(
  rows: T[],
  limit: number,
): { page: T[]; nextCursor: string | null } {
  const page = rows.slice(0, limit)
  if (rows.length <= limit) {
    return { nextCursor: null, page }
  }
  const last = page.at(-1)
  return {
    nextCursor: last
      ? encodeCursor({
          createdAt: last.createdAt.toISOString(),
          id: last.id,
        })
      : null,
    page,
  }
}
