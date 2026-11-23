import { and, eq, inArray, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { formatAmount } from '@/lib/money'

export interface PublicRoundBet {
  amount: string
  status?: 'active' | 'cashed_out' | 'lost'
  userId: string
}

export async function loadRoundBets(
  db: Db,
  roundId: string,
  gameId: string,
): Promise<PublicRoundBet[]> {
  const bets = await db.query.gameBet.findMany({
    columns: {
      amount: true,
      currency: true,
      status: true,
      userId: true,
    },
    where: and(
      eq(schema.gameBet.gameId, gameId),
      sql`${schema.gameBet.result} ->> 'roundId' = ${roundId}`,
    ),
  })
  const codes = [...new Set(bets.map((bet) => bet.currency))]
  const currencies = codes.length
    ? await db
        .select()
        .from(schema.currency)
        .where(inArray(schema.currency.code, codes))
    : []
  const decimals = new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )

  return bets.flatMap((bet) => {
    if (bet.status === 'cancelled') {
      return []
    }
    const scale = decimals.get(bet.currency)
    if (scale === undefined) {
      return []
    }
    let status: 'active' | 'cashed_out' | 'lost' = 'lost'
    if (bet.status === 'active') {
      status = 'active'
    } else if (bet.status === 'cashed_out') {
      status = 'cashed_out'
    }
    return [
      {
        amount: formatAmount(bet.amount, scale),
        status,
        userId: bet.userId,
      },
    ]
  })
}
