import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { badRequest, conflict, forbidden, notFound } from '@/lib/domain-errors'
import {
  assertBetAllowedInTransaction,
  recordBetRejected,
} from '@/modules/risk/service'
import { isRiskRejection } from '@/modules/risk/util'
import { ensureWallet } from '@/modules/wallet/service'

import { drawBattleInTransaction } from './draw'
import { isBattleJoinable } from './engine'
import {
  cancelIfNoHumans,
  debitBot,
  debitPlayer,
  findHouse,
  insertPlayer,
  lockBattle,
  refundPlayer,
} from './funding'
import { assertBattleStatus } from './guards'
import { riskContext } from './helpers'
import { assertVisible, getBattle, loadBattle, loadSettings } from './queries'
import type { JoinBattleRequest } from './schema'
import { battlePlayerSeed } from './util'

export async function joinBattle(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
  input: JoinBattleRequest,
) {
  const battle = await loadBattle(db, battleId)
  await assertVisible(db, battle, userId, input.inviteToken)
  assertBattleStatus(battle.status)
  if (!isBattleJoinable(battle.status)) {
    throw conflict('This room has already started')
  }
  const wallet = await ensureWallet(db, userId, battle.currency)
  const playerId = randomUUID()
  const risk = riskContext({
    amount: battle.entryAmount,
    battleId,
    currency: battle.currency,
    playerId,
    userId,
  })
  let filled = false
  try {
    await db.transaction(async (tx) => {
      const locked = await lockBattle(tx, battleId)
      if (locked.status !== 'waiting') {
        throw conflict('This room has already started')
      }
      const players = await tx.query.caseBattlePlayer.findMany({
        where: eq(schema.caseBattlePlayer.battleId, battleId),
      })
      if (players.some((entry) => entry.userId === userId)) {
        throw conflict('You already hold a seat in this room')
      }
      let occupied = players.length
      let seat = input.seat
      if (seat === undefined) {
        seat = Array.from(
          { length: locked.slotCount },
          (_, index) => index,
        ).find((candidate) =>
          players.every((entry) => entry.seat !== candidate),
        )
        if (seat === undefined) {
          const bot = players.find((entry) => entry.isBot)
          if (!bot) {
            throw conflict('This room is full')
          }
          seat = bot.seat
          await refundPlayer(tx, locked, bot)
          await tx
            .delete(schema.caseBattlePlayer)
            .where(eq(schema.caseBattlePlayer.id, bot.id))
          occupied -= 1
        }
      } else {
        if (seat >= locked.slotCount) {
          throw badRequest('That seat does not exist')
        }
        const occupant = players.find((entry) => entry.seat === seat)
        if (occupant && !occupant.isBot) {
          throw conflict('That seat is already taken')
        }
        if (occupant) {
          await refundPlayer(tx, locked, occupant)
          await tx
            .delete(schema.caseBattlePlayer)
            .where(eq(schema.caseBattlePlayer.id, occupant.id))
          occupied -= 1
        }
      }
      await assertBetAllowedInTransaction(tx, risk)
      await insertPlayer(tx, {
        battle: locked,
        clientSeed: input.clientSeed ?? battlePlayerSeed(),
        isBot: false,
        playerId,
        seat,
        userId,
        walletId: wallet.id,
      })
      await debitPlayer(tx, { battle: locked, playerId, walletId: wallet.id })
      filled = occupied + 1 >= locked.slotCount
      if (filled) {
        // Draw inside the seating transaction. The previous version drew after
        // the commit, so a failed draw left the last player charged in a room
        // that never started.
        await drawBattleInTransaction(tx, config, battleId)
      }
    })
  } catch (error) {
    if (isRiskRejection(error)) {
      await recordBetRejected(db, risk, error.code)
    }
    throw error
  }

  return getBattle(db, config, battleId, userId)
}

export async function leaveBattle(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
) {
  const result = await db.transaction(async (tx) => {
    const battle = await lockBattle(tx, battleId)
    if (battle.status !== 'waiting') {
      throw conflict('This room has started; seats can no longer be released')
    }
    const player = await tx.query.caseBattlePlayer.findFirst({
      where: and(
        eq(schema.caseBattlePlayer.battleId, battleId),
        eq(schema.caseBattlePlayer.userId, userId),
      ),
    })
    if (!player) {
      throw notFound('You do not hold a seat in this room')
    }
    await refundPlayer(tx, battle, player)
    await tx
      .delete(schema.caseBattlePlayer)
      .where(eq(schema.caseBattlePlayer.id, player.id))
    const remaining = await tx.query.caseBattlePlayer.findMany({
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    })
    await cancelIfNoHumans(tx, battle, remaining)
    return battle
  })
  return getBattle(db, config, result.id, userId)
}

export async function moveBattleSeat(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
  seatNumber: number,
) {
  await db.transaction(async (tx) => {
    const battle = await lockBattle(tx, battleId)
    if (battle.status !== 'waiting') {
      throw conflict('This room has already started')
    }
    if (seatNumber >= battle.slotCount) {
      throw badRequest('That seat does not exist')
    }
    const player = await tx.query.caseBattlePlayer.findFirst({
      where: and(
        eq(schema.caseBattlePlayer.battleId, battleId),
        eq(schema.caseBattlePlayer.userId, userId),
      ),
    })
    if (!player) {
      throw forbidden('You do not hold a seat in this room')
    }
    if (player.seat === seatNumber) {
      return
    }
    if (!battle.teamSize) {
      throw conflict('Seat moves are only available in team rooms')
    }
    if (
      Math.floor(player.seat / battle.teamSize) ===
      Math.floor(seatNumber / battle.teamSize)
    ) {
      throw conflict('You are already on that team')
    }
    const taken = await tx.query.caseBattlePlayer.findFirst({
      where: and(
        eq(schema.caseBattlePlayer.battleId, battleId),
        eq(schema.caseBattlePlayer.seat, seatNumber),
      ),
    })
    if (taken) {
      throw conflict('That seat is already taken')
    }
    await tx
      .update(schema.caseBattlePlayer)
      .set({ seat: seatNumber })
      .where(eq(schema.caseBattlePlayer.id, player.id))
  })
  return getBattle(db, config, battleId, userId)
}

export async function addBattleBot(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
  seatNumber: number,
) {
  const battle = await loadBattle(db, battleId)
  if (battle.createdByUserId !== userId) {
    throw forbidden('Only the host can add a bot')
  }
  const settings = await loadSettings(db)
  if (!settings.botEnabled) {
    throw badRequest('Bots are not enabled')
  }
  const house = await findHouse(db)
  const wallet = await ensureWallet(db, house.id, battle.currency)
  await db.transaction(async (tx) => {
    const locked = await lockBattle(tx, battleId)
    if (locked.status !== 'waiting') {
      throw conflict('This room has already started')
    }
    if (seatNumber >= locked.slotCount) {
      throw badRequest('That seat does not exist')
    }
    const taken = await tx.query.caseBattlePlayer.findFirst({
      where: and(
        eq(schema.caseBattlePlayer.battleId, battleId),
        eq(schema.caseBattlePlayer.seat, seatNumber),
      ),
    })
    if (taken) {
      throw conflict('That seat is already taken')
    }
    const playerId = randomUUID()
    await insertPlayer(tx, {
      battle: locked,
      clientSeed: battlePlayerSeed(),
      isBot: true,
      playerId,
      seat: seatNumber,
      userId: null,
      walletId: wallet.id,
    })
    await debitBot(tx, { battle: locked, playerId, walletId: wallet.id })
  })
  return getBattle(db, config, battleId, userId)
}

export async function fillBattleBots(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
) {
  const battle = await loadBattle(db, battleId)
  if (battle.createdByUserId !== userId) {
    throw forbidden('Only the host can fill bots')
  }
  const settings = await loadSettings(db)
  if (!settings.botEnabled) {
    throw badRequest('Bots are not enabled')
  }
  const house = await findHouse(db)
  const wallet = await ensureWallet(db, house.id, battle.currency)
  await db.transaction(async (tx) => {
    const locked = await lockBattle(tx, battleId)
    if (locked.status !== 'waiting') {
      throw conflict('This room has already started')
    }
    const players = await tx.query.caseBattlePlayer.findMany({
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    })
    for (let seat = 0; seat < locked.slotCount; seat += 1) {
      if (players.some((player) => player.seat === seat)) {
        continue
      }
      const playerId = randomUUID()
      await insertPlayer(tx, {
        battle: locked,
        clientSeed: battlePlayerSeed(),
        isBot: true,
        playerId,
        seat,
        userId: null,
        walletId: wallet.id,
      })
      await debitBot(tx, { battle: locked, playerId, walletId: wallet.id })
    }
  })
  return getBattle(db, config, battleId, userId)
}

export async function clearBattleBots(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
) {
  const battle = await loadBattle(db, battleId)
  if (battle.createdByUserId !== userId) {
    throw forbidden('Only the host can remove bots')
  }
  await db.transaction(async (tx) => {
    const locked = await lockBattle(tx, battleId)
    if (locked.status !== 'waiting') {
      throw conflict('This room has already started')
    }
    const players = await tx.query.caseBattlePlayer.findMany({
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    })
    for (const player of players) {
      if (!player.isBot) {
        continue
      }
      await refundPlayer(tx, locked, player)
      await tx
        .delete(schema.caseBattlePlayer)
        .where(eq(schema.caseBattlePlayer.id, player.id))
    }
  })
  return getBattle(db, config, battleId, userId)
}

export async function removeBattleBot(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
  seatNumber: number,
) {
  const battle = await loadBattle(db, battleId)
  if (battle.createdByUserId !== userId) {
    throw forbidden('Only the host can remove a bot')
  }
  await db.transaction(async (tx) => {
    const locked = await lockBattle(tx, battleId)
    if (locked.status !== 'waiting') {
      throw conflict('This room has already started')
    }
    const player = await tx.query.caseBattlePlayer.findFirst({
      where: and(
        eq(schema.caseBattlePlayer.battleId, battleId),
        eq(schema.caseBattlePlayer.seat, seatNumber),
      ),
    })
    if (!player || !player.isBot) {
      throw notFound('Bot seat not found')
    }
    await refundPlayer(tx, locked, player)
    await tx
      .delete(schema.caseBattlePlayer)
      .where(eq(schema.caseBattlePlayer.id, player.id))
  })
  return getBattle(db, config, battleId, userId)
}
