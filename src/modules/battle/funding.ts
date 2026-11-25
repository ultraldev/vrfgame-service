import { eq, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { failedDependency, notFound } from '@/lib/domain-errors'
import { recordBetRefundInTransaction } from '@/modules/risk/service'
import {
  creditInTransaction,
  debitInTransaction,
} from '@/modules/wallet/ledger'
import type { WalletTransaction } from '@/modules/wallet/ledger'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { riskContext } from './helpers'

type BattleRow = typeof schema.caseBattle.$inferSelect
type BattlePlayerRow = typeof schema.caseBattlePlayer.$inferSelect

export async function lockBattle(tx: WalletTransaction, battleId: string) {
  const [battle] = await tx
    .select()
    .from(schema.caseBattle)
    .where(eq(schema.caseBattle.id, battleId))
    .for('update')
  if (!battle) {
    throw notFound('Battle not found')
  }
  return battle
}

export async function insertPlayer(
  tx: WalletTransaction,
  input: {
    battle: BattleRow
    clientSeed: string
    isBot: boolean
    playerId: string
    seat: number
    userId: string | null
    walletId: string
  },
) {
  const [player] = await tx
    .insert(schema.caseBattlePlayer)
    .values({
      battleId: input.battle.id,
      clientSeed: input.clientSeed,
      id: input.playerId,
      isBot: input.isBot,
      seat: input.seat,
      userId: input.userId,
      walletId: input.walletId,
    })
    .returning()
  if (!player) {
    throw new Error('Failed to create battle player')
  }
  return player
}

export async function debitPlayer(
  tx: WalletTransaction,
  input: {
    battle: BattleRow
    playerId: string
    walletId: string
  },
) {
  await debitInTransaction(tx, {
    amount: input.battle.entryAmount,
    idempotencyKey: `battle:${input.battle.id}:seat:${input.playerId}:bet`,
    reference: {
      referenceId: input.battle.id,
      referenceType: WALLET_REFERENCES.caseBattleBet,
    },
    walletId: input.walletId,
  })
  await tx
    .update(schema.caseBattle)
    .set({
      totalPot: sql`${schema.caseBattle.totalPot} + ${input.battle.entryAmount}`,
      updatedAt: new Date(),
    })
    .where(eq(schema.caseBattle.id, input.battle.id))
}

export async function debitBot(
  tx: WalletTransaction,
  input: {
    battle: BattleRow
    playerId: string
    walletId: string
  },
) {
  await debitInTransaction(tx, {
    amount: input.battle.entryAmount,
    idempotencyKey: `battle:${input.battle.id}:seat:${input.playerId}:bot-bet`,
    reference: {
      referenceId: input.battle.id,
      referenceType: WALLET_REFERENCES.caseBattleBotBet,
    },
    walletId: input.walletId,
  })
  await tx
    .update(schema.caseBattle)
    .set({
      totalPot: sql`${schema.caseBattle.totalPot} + ${input.battle.entryAmount}`,
      updatedAt: new Date(),
    })
    .where(eq(schema.caseBattle.id, input.battle.id))
}

export async function refundPlayer(
  tx: WalletTransaction,
  battle: BattleRow,
  player: BattlePlayerRow,
) {
  if (!player.isBot && player.userId) {
    await recordBetRefundInTransaction(
      tx,
      riskContext({
        amount: battle.entryAmount,
        battleId: battle.id,
        currency: battle.currency,
        playerId: player.id,
        userId: player.userId,
      }),
      player.joinedAt,
    )
  }
  const referenceType = player.isBot
    ? WALLET_REFERENCES.caseBattleBotRefund
    : WALLET_REFERENCES.caseBattleRefund
  await creditInTransaction(tx, {
    amount: battle.entryAmount,
    idempotencyKey: `battle:${battle.id}:seat:${player.id}:refund`,
    reference: { referenceId: battle.id, referenceType },
    walletId: player.walletId,
  })
  await tx
    .update(schema.caseBattle)
    .set({
      totalPot: sql`greatest(${schema.caseBattle.totalPot} - ${battle.entryAmount}, 0)`,
      updatedAt: new Date(),
    })
    .where(eq(schema.caseBattle.id, battle.id))
}

export async function findHouse(db: Db) {
  const house = await db.query.user.findFirst({
    columns: { id: true },
    where: eq(schema.user.email, 'house@system.local'),
  })
  if (!house) {
    throw failedDependency('House user is not configured')
  }
  return house
}

export async function cancelIfNoHumans(
  tx: WalletTransaction,
  battle: BattleRow,
  players: BattlePlayerRow[],
) {
  const remaining = players.filter((player) => !player.isBot)
  if (remaining.length > 0) {
    return false
  }
  for (const bot of players.filter((player) => player.isBot)) {
    await refundPlayer(tx, battle, bot)
  }
  await tx
    .update(schema.caseBattle)
    .set({
      cancelledAt: new Date(),
      status: 'cancelled',
      totalPot: sql`0`,
      updatedAt: new Date(),
    })
    .where(eq(schema.caseBattle.id, battle.id))
  return true
}
