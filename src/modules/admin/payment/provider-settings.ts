import { eq } from 'drizzle-orm'
import type * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { domainError } from '@/lib/domain-errors'
import type { PaymentModule } from '@/modules/payments/container'

import type { AdminPaymentProviderUpdate } from './schema'

export function paymentProviderRecord(
  row: typeof schema.paymentProvider.$inferSelect,
  payments: PaymentModule,
) {
  const crypto = payments.crypto.providers.find(row.code)
  const fiat = payments.fiat.providers.find(row.code)
  return {
    code: row.code,
    configured: (crypto ?? fiat)?.isConfigured() ?? false,
    depositEnabled: row.depositEnabled,
    enabled: row.enabled,
    id: row.id,
    name: row.name,
    rails: [
      ...(crypto ? (['crypto'] as const) : []),
      ...(fiat ? (['fiat'] as const) : []),
    ],
    withdrawalEnabled: row.withdrawalEnabled,
  }
}

export async function listPaymentProviders(
  db: Db,
  payments: PaymentModule,
  rail?: 'crypto' | 'fiat',
) {
  const rows = await db.query.paymentProvider.findMany({
    orderBy: (table, { asc }) => [asc(table.code)],
  })
  return {
    items: rows
      .map((row) => paymentProviderRecord(row, payments))
      .filter(
        (provider) => rail === undefined || provider.rails.includes(rail),
      ),
  }
}

export async function updatePaymentProvider(
  db: Db,
  providerId: string,
  input: z.infer<typeof AdminPaymentProviderUpdate>,
) {
  const [updated] = await db
    .update(schema.paymentProvider)
    .set({
      ...(input.depositEnabled === undefined
        ? {}
        : { depositEnabled: input.depositEnabled }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.withdrawalEnabled === undefined
        ? {}
        : { withdrawalEnabled: input.withdrawalEnabled }),
      updatedAt: new Date(),
    })
    .where(eq(schema.paymentProvider.id, providerId))
    .returning()
  if (!updated) {
    throw domainError(404, 'Payment provider not found')
  }
  return updated
}
