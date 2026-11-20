import { eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { badRequest, serviceUnavailable } from '@/lib/domain-errors'

export async function currency(db: Db, requested?: string) {
  const code = requested?.trim().toUpperCase()
  if (requested !== undefined && !code) {
    throw badRequest('Currency is required')
  }

  const row = code
    ? await db.query.currency.findFirst({
        where: eq(schema.currency.code, code),
      })
    : await db.query.currency.findFirst({
        orderBy: (table, { asc }) => [asc(table.code)],
        where: eq(schema.currency.enabled, true),
      })

  if (!row) {
    throw code
      ? badRequest(`Unsupported currency: ${code}`)
      : serviceUnavailable('No active currency')
  }

  return row
}
