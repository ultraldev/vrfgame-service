import { eq, or } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { notFound } from '@/lib/domain-errors'

export type RaffleRoundRow = typeof schema.raffleRound.$inferSelect
export type RaffleSkuRow = typeof schema.raffleSku.$inferSelect

export async function requireRound(db: Db, roundId: string) {
  const round = await db.query.raffleRound.findFirst({
    where: eq(schema.raffleRound.id, roundId),
  })
  if (!round) {
    throw notFound('Raffle round not found')
  }
  return round
}

export async function requireSku(db: Db, idOrSlug: string) {
  const sku = await db.query.raffleSku.findFirst({
    where: or(
      eq(schema.raffleSku.id, idOrSlug),
      eq(schema.raffleSku.slug, idOrSlug),
    ),
  })
  if (!sku) {
    throw notFound('Raffle not found')
  }
  return sku
}
