import { and, asc, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { conflict } from '@/lib/domain-errors'
import { capAmount } from '@/lib/money'
import { decryptSeed } from '@/lib/seed-cipher'
import { caseUnitInterval, pickCrateItemIndex } from '@/modules/case/util'
import { getDefaultBetLimits } from '@/modules/game/limits'
import { recordBetPayoutInTransaction } from '@/modules/risk/service'
import { creditInTransaction } from '@/modules/wallet/ledger'
import type { WalletTransaction } from '@/modules/wallet/ledger'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { loadRevisions } from './draw'
import {
  battleTeams,
  battleTeamsActive,
  settleBattlePot,
  settleTeamPot,
} from './engine'
import { lockBattle } from './funding'
import { assertBattleMode } from './guards'
import { riskContext } from './helpers'
import { loadBattle } from './queries'

function rankBySeat(ranked: { rank: number; seat: number }[]) {
  return new Map(ranked.map((entry) => [entry.seat, entry.rank]))
}

async function attributeSettlementToOpens(
  tx: WalletTransaction,
  battleId: string,
  userId: string,
  payout: bigint,
) {
  if (payout <= 0n) {
    return
  }
  const opens = await tx.query.caseOpen.findMany({
    columns: { id: true },
    where: and(
      eq(schema.caseOpen.battleId, battleId),
      eq(schema.caseOpen.userId, userId),
    ),
  })
  if (opens.length === 0) {
    return
  }
  const count = BigInt(opens.length)
  const each = payout / count
  const remainder = payout % count
  for (const [index, open] of opens.entries()) {
    await tx
      .update(schema.caseOpen)
      .set({ payout: each + (BigInt(index) < remainder ? 1n : 0n) })
      .where(eq(schema.caseOpen.id, open.id))
  }
}

export async function settleBattle(
  db: Db,
  config: AppConfig,
  battleId: string,
) {
  const result = await db.transaction(async (tx) => {
    const battle = await lockBattle(tx, battleId)
    if (battle.status !== 'in_progress') {
      return null
    }
    assertBattleMode(battle.mode)
    const mode = battle.mode
    const players = await tx.query.caseBattlePlayer.findMany({
      orderBy: [asc(schema.caseBattlePlayer.seat)],
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    })
    const rounds = await tx.query.caseBattleRound.findMany({
      where: eq(schema.caseBattleRound.battleId, battleId),
    })
    if (rounds.some((round) => !round.revealedAt)) {
      throw conflict('Every round must be revealed before settlement')
    }
    // The prize pool is the sum of the crates actually dropped, not the entry
    // fees collected. The platform keeps `entryAmount * seats - dropValue`
    // (minus rake), so the two figures differ by design and `case_battle.total_pot`
    // is only a display value.
    const dropValue = rounds.reduce((sum, round) => sum + round.value, 0n)
    const seats = players.map((player) => player.seat)
    let payouts: Map<number, bigint>
    let rank: Map<number, number>
    if (battle.teamSize && battleTeamsActive(seats, battle.teamSize)) {
      const settlement = settleTeamPot({
        mode,
        pot: dropValue,
        rakeBps: battle.rakeBps,
        teams: battleTeams(seats, battle.teamSize),
        totals: players.map((player) => ({
          seat: player.seat,
          totalValue: player.totalValue,
        })),
      })
      payouts = settlement.payouts
      rank = new Map(
        settlement.rankedTeams.flatMap((team) =>
          team.seats.map((seat) => [seat, team.rank] as const),
        ),
      )
    } else {
      const settlement = settleBattlePot({
        mode,
        pot: dropValue,
        rakeBps: battle.rakeBps,
        sharesBps: [10_000],
        totals: players.map((player) => ({
          seat: player.seat,
          totalValue: player.totalValue,
        })),
      })
      payouts = settlement.payouts
      rank = rankBySeat(settlement.ranked)
    }
    const active = await findCurrency(db, battle.currency)
    const limits = getDefaultBetLimits(config, active)
    const userIds: string[] = []
    for (const player of players) {
      const rawPayout = payouts.get(player.seat) ?? 0n
      // Battle payouts must respect the same global payout cap every other
      // game applies; a single jackpot drop could otherwise exceed it.
      const payout = capAmount(rawPayout, limits.maxPayout)
      await tx
        .update(schema.caseBattlePlayer)
        .set({
          finalValue: player.totalValue,
          payout,
          payoutCapped: payout < rawPayout,
          rank: rank.get(player.seat),
        })
        .where(eq(schema.caseBattlePlayer.id, player.id))
      if (player.userId) {
        userIds.push(player.userId)
        if (player.isBot === false) {
          await recordBetPayoutInTransaction(
            tx,
            riskContext({
              amount: battle.entryAmount,
              battleId: battle.id,
              currency: battle.currency,
              playerId: player.id,
              userId: player.userId,
            }),
            payout,
            player.joinedAt,
          )
        }
      }
      if (payout > 0n) {
        await creditInTransaction(tx, {
          amount: payout,
          idempotencyKey: `battle:${battle.id}:seat:${player.id}:payout`,
          reference: {
            referenceId: battle.id,
            referenceType: player.isBot
              ? WALLET_REFERENCES.caseBattleBotPayout
              : WALLET_REFERENCES.caseBattlePayout,
          },
          walletId: player.walletId,
        })
      }
      if (player.userId && player.isBot === false) {
        await attributeSettlementToOpens(tx, battle.id, player.userId, payout)
      }
    }
    await tx
      .update(schema.caseBattle)
      .set({
        settledAt: new Date(),
        status: 'settled',
        updatedAt: new Date(),
      })
      .where(eq(schema.caseBattle.id, battle.id))
    return { battle, userIds }
  })
  return result
}

export async function verifyBattle(
  db: Db,
  config: AppConfig,
  battleId: string,
) {
  const battle = await loadBattle(db, battleId)
  if (!(battle.serverSeedHash && battle.clientSeed)) {
    throw conflict('This room has not been drawn yet')
  }
  const [players, rounds] = await Promise.all([
    db.query.caseBattlePlayer.findMany({
      columns: { clientSeed: true, seat: true },
      orderBy: [asc(schema.caseBattlePlayer.seat)],
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    }),
    db.query.caseBattleRound.findMany({
      orderBy: [
        asc(schema.caseBattleRound.roundIndex),
        asc(schema.caseBattleRound.seat),
      ],
      where: eq(schema.caseBattleRound.battleId, battleId),
    }),
  ])
  const base: {
    battleId: string
    clientSeed: string
    message: string
    rounds: {
      expectedItemIndex: number
      itemIndex: number
      nonce: number
      revisionId: string
      roundIndex: number
      seat: number
      valid: boolean
    }[]
    seatClientSeeds: string[]
    serverSeed: string | null
    serverSeedHash: string
    slotCount: number
    valid: boolean
  } = {
    battleId,
    clientSeed: battle.clientSeed,
    message: 'Server seed is revealed once the room settles',
    rounds: [],
    seatClientSeeds: players.map((player) => player.clientSeed),
    serverSeed: null,
    serverSeedHash: battle.serverSeedHash,
    slotCount: battle.slotCount,
    valid: false,
  }
  if (battle.status !== 'settled' || !battle.serverSeed) {
    return base
  }
  const serverSeed = decryptSeed(battle.serverSeed, config)
  const clientSeed = battle.clientSeed
  const revisions = await loadRevisions(db, battle.cases)
  const checked = rounds.map((round) => {
    const revision = revisions.get(round.revisionId)
    const expectedItemIndex = revision
      ? pickCrateItemIndex(
          revision.items,
          caseUnitInterval(serverSeed, clientSeed, round.nonce),
        )
      : -1
    return {
      expectedItemIndex,
      itemIndex: round.result.itemIndex,
      nonce: round.nonce,
      revisionId: round.revisionId,
      roundIndex: round.roundIndex,
      seat: round.seat,
      valid: expectedItemIndex === round.result.itemIndex,
    }
  })
  return {
    ...base,
    message: 'Verification data is complete',
    rounds: checked,
    serverSeed,
    valid: checked.every((round) => round.valid),
  }
}
