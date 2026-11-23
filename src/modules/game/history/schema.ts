import * as z from 'zod'

const GameSlug = z.enum(['crash', 'dice', 'hilo', 'mines', 'plinko', 'wheel'])

export const GameHistoryQuery = z.object({
  currency: z.string().trim().min(1).max(16).optional(),
  cursor: z.string().trim().min(1).max(512).optional(),
  game: GameSlug.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

export type GameHistoryFilters = z.infer<typeof GameHistoryQuery>

export const GameHistoryItem = z.object({
  amount: z.string(),
  betId: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  game: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  payout: z.string(),
  status: z.string(),
})

export const GameHistoryList = z.object({
  items: z.array(GameHistoryItem),
  nextCursor: z.string().nullable(),
})

export const GameStatistics = z.object({
  bets: z.number().int().nonnegative(),
  decimals: z.number().int().nonnegative(),
  reportingCurrency: z.string(),
  wagered: z.string(),
  wins: z.number().int().nonnegative(),
})

export const RecentBetsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
})

export const RecentBet = z.object({
  amount: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  game: z.string(),
  id: z.string(),
  payout: z.string(),
  user: z.object({
    avatarUrl: z.string().nullable(),
    name: z.string(),
  }),
  won: z.boolean(),
})

export const RecentBets = z.object({
  items: z.array(RecentBet),
})

z.globalRegistry.add(GameHistoryItem, { id: 'GameHistoryItem' })
z.globalRegistry.add(GameHistoryList, { id: 'GameHistoryList' })
z.globalRegistry.add(GameStatistics, { id: 'GameStatistics' })
z.globalRegistry.add(RecentBet, { id: 'RecentBet' })
z.globalRegistry.add(RecentBets, { id: 'RecentBets' })
