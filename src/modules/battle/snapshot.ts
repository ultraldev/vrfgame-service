import type * as schema from '@/db/schema'
import { formatAmount } from '@/lib/money'

import { isBattleMode, isBattleStatus, isBattleVisibility } from './util'

export interface BattlePlayerView {
  player: typeof schema.caseBattlePlayer.$inferSelect
  user: {
    image: string | null
    name: string
  } | null
}

type BattleRow = typeof schema.caseBattle.$inferSelect
type BattleRoundRow = typeof schema.caseBattleRound.$inferSelect

function multiplier(centi: number) {
  return `${Math.trunc(centi / 100)}.${(centi % 100).toString().padStart(2, '0')}`
}

function playerView(entry: BattlePlayerView, decimals: number) {
  return {
    avatarUrl: entry.user?.image ?? null,
    isBot: entry.player.isBot,
    name: entry.user?.name ?? 'Bot',
    payout: formatAmount(entry.player.payout, decimals),
    payoutCapped: entry.player.payoutCapped,
    rank: entry.player.rank,
    seat: entry.player.seat,
    totalValue: formatAmount(entry.player.totalValue, decimals),
    userId: entry.player.userId,
  }
}

export function battleSummary(
  battle: BattleRow,
  players: BattlePlayerView[],
  decimals: number,
) {
  if (
    !isBattleMode(battle.mode) ||
    !isBattleStatus(battle.status) ||
    !isBattleVisibility(battle.visibility)
  ) {
    throw new Error('Battle row contains an unsupported state')
  }
  const mode = battle.mode
  const status = battle.status
  const visibility = battle.visibility
  return {
    cases: battle.cases.map((entry) => ({
      coverUrl: entry.coverUrl,
      index: entry.index,
      name: entry.crateName,
      price: formatAmount(BigInt(entry.price), decimals),
      slug: entry.crateSlug,
    })),
    createdAt: battle.createdAt.toISOString(),
    createdByUserId: battle.createdByUserId,
    currency: battle.currency,
    decimals,
    entryAmount: formatAmount(battle.entryAmount, decimals),
    filledSeats: players.length,
    group: battle.teamSize !== null,
    id: battle.id,
    mode,
    players: players
      .toSorted((left, right) => left.player.seat - right.player.seat)
      .map((entry) => playerView(entry, decimals)),
    roundCount: battle.roundCount,
    status,
    teamSize: battle.teamSize,
    totalPot: formatAmount(battle.totalPot, decimals),
    visibility,
  }
}

export function battleRound(round: BattleRoundRow, decimals: number) {
  if (!round.revealedAt) {
    throw new Error('Cannot serialize an unrevealed battle round')
  }
  return {
    itemId: round.result.itemId,
    itemImageUrl: round.result.itemImageUrl,
    itemIndex: round.result.itemIndex,
    itemName: round.result.itemName,
    itemRarity: round.result.itemRarity,
    multiplier: multiplier(round.result.multiplierCenti),
    revealedAt: round.revealedAt.toISOString(),
    roundIndex: round.roundIndex,
    seat: round.seat,
    value: formatAmount(round.value, decimals),
  }
}

export function battleSnapshot(input: {
  battle: BattleRow
  clientSeed: string | null
  decimals: number
  inviteToken: string | null
  players: BattlePlayerView[]
  rounds: BattleRoundRow[]
  serverSeed: string | null
}) {
  return {
    ...battleSummary(input.battle, input.players, input.decimals),
    clientSeed: input.clientSeed,
    inviteToken: input.inviteToken,
    lockedAt: input.battle.lockedAt?.toISOString() ?? null,
    rakeBps: input.battle.rakeBps,
    roundDurationMs: input.battle.roundDurationMs,
    rounds: input.rounds.map((round) => battleRound(round, input.decimals)),
    serverSeed: input.serverSeed,
    serverSeedHash: input.battle.serverSeedHash,
    settledAt: input.battle.settledAt?.toISOString() ?? null,
    slotCount: input.battle.slotCount,
    startedAt: input.battle.startedAt?.toISOString() ?? null,
  }
}
