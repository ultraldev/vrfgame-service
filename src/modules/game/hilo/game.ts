import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { notFound } from '@/lib/domain-errors'

export const HILO_SLUG = 'hilo'

export async function requireHiloGame(db: Db) {
  const game = await db.query.game.findFirst({
    columns: { id: true, rtp: true },
    where: and(
      eq(schema.game.slug, HILO_SLUG),
      eq(schema.game.status, 'active'),
    ),
  })
  if (!game) {
    throw notFound('Hilo game not found')
  }
  return game
}
