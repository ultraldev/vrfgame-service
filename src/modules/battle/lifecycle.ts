import { randomUUID } from 'node:crypto'

import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { conflict, forbidden } from '@/lib/domain-errors'
import { hashGameBetRequest } from '@/modules/game/bets'
import { ensureWallet } from '@/modules/wallet/service'

import { resolveCases } from './create'
import { lockAndDraw } from './draw'
import {
  debitBot,
  findHouse,
  insertPlayer,
  lockBattle,
  refundPlayer,
} from './funding'
import { getBattle, loadBattle, loadSettings } from './queries'
import { battlePlayerSeed } from './util'

type BattleRow = typeof schema.caseBattle.$inferSelect
type BattleRoundRow = typeof schema.caseBattleRound.$inferSelect

export async function startBattle(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
) {
  const battle = await loadBattle(db, battleId)
  if (battle.createdByUserId !== userId) {
    throw forbidden('Only the host can start this room')
  }
  if (battle.status !== 'waiting') {
    throw conflict('This room has already started')
  }
  const players = await db.query.caseBattlePlayer.findMany({
    columns: { id: true },
    where: eq(schema.caseBattlePlayer.battleId, battleId),
  })
  if (players.length < 2) {
    throw conflict('A room needs two funded seats before it can start')
  }
  if (battle.teamSize && players.length < battle.slotCount) {
    throw conflict('A grouped room must be full before it can start')
  }
  await lockAndDraw(db, config, battleId)
  return getBattle(db, config, battleId, userId)
}

export async function cancelBattle(
  db: Db,
  config: AppConfig,
  userId: string,
  battleId: string,
) {
  await db.transaction(async (tx) => {
    const battle = await lockBattle(tx, battleId)
    if (battle.createdByUserId !== userId) {
      throw forbidden('Only the host can cancel this room')
    }
    if (battle.status !== 'waiting') {
      throw conflict('Only a waiting room can be cancelled')
    }
    const players = await tx.query.caseBattlePlayer.findMany({
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    })
    for (const player of players) {
      await refundPlayer(tx, battle, player)
    }
    await tx
      .update(schema.caseBattle)
      .set({
        cancelledAt: new Date(),
        status: 'cancelled',
        totalPot: sql`0`,
        updatedAt: new Date(),
      })
      .where(eq(schema.caseBattle.id, battleId))
  })
  return getBattle(db, config, battleId, userId)
}

export function expireBattle(db: Db, battleId: string) {
  return db.transaction(async (tx) => {
    const battle = await lockBattle(tx, battleId)
    if (battle.status !== 'waiting') {
      return null
    }
    const players = await tx.query.caseBattlePlayer.findMany({
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    })
    for (const player of players) {
      await refundPlayer(tx, battle, player)
    }
    const [cancelled] = await tx
      .update(schema.caseBattle)
      .set({
        cancelledAt: new Date(),
        status: 'cancelled',
        totalPot: sql`0`,
        updatedAt: new Date(),
      })
      .where(eq(schema.caseBattle.id, battleId))
      .returning()
    return cancelled ?? null
  })
}

export async function beginBattle(db: Db, battleId: string) {
  const [started] = await db
    .update(schema.caseBattle)
    .set({
      startedAt: new Date(),
      status: 'in_progress',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.caseBattle.id, battleId),
        eq(schema.caseBattle.status, 'locked'),
      ),
    )
    .returning()
  return started ?? null
}

export async function revealDueRounds(db: Db, battleId: string) {
  const battle = await loadBattle(db, battleId)
  if (!battle.startedAt) {
    return []
  }
  const dueThrough = Math.floor(
    (Date.now() - battle.startedAt.getTime()) / battle.roundDurationMs,
  )
  if (dueThrough < 0) {
    return []
  }
  return db.transaction(async (tx) => {
    const pending = await tx.query.caseBattleRound.findMany({
      orderBy: [
        asc(schema.caseBattleRound.roundIndex),
        asc(schema.caseBattleRound.seat),
      ],
      where: and(
        eq(schema.caseBattleRound.battleId, battleId),
        isNull(schema.caseBattleRound.revealedAt),
      ),
    })
    const due = pending.filter((round) => round.roundIndex <= dueThrough)
    if (due.length === 0) {
      return []
    }
    const byRound = new Map<number, BattleRoundRow[]>()
    for (const round of due) {
      const bucket = byRound.get(round.roundIndex)
      if (bucket) {
        bucket.push(round)
      } else {
        byRound.set(round.roundIndex, [round])
      }
    }
    const events: { roundIndex: number; rounds: BattleRoundRow[] }[] = []
    for (const [roundIndex, rounds] of [...byRound.entries()].toSorted(
      (left, right) => left[0] - right[0],
    )) {
      const claimed = await tx
        .update(schema.caseBattleRound)
        .set({ revealedAt: new Date() })
        .where(
          and(
            inArray(
              schema.caseBattleRound.id,
              rounds.map((round) => round.id),
            ),
            isNull(schema.caseBattleRound.revealedAt),
          ),
        )
        .returning()
      for (const round of claimed) {
        await tx
          .update(schema.caseBattlePlayer)
          .set({
            totalValue: sql`${schema.caseBattlePlayer.totalValue} + ${round.value}`,
          })
          .where(eq(schema.caseBattlePlayer.id, round.playerId))
      }
      if (claimed.length > 0) {
        events.push({ roundIndex, rounds: claimed })
      }
    }
    return events
  })
}

export function listLockedBattleIds(db: Db) {
  return db.query.caseBattle.findMany({
    columns: { id: true },
    where: eq(schema.caseBattle.status, 'locked'),
  })
}

export function listRunningBattleIds(db: Db) {
  return db.query.caseBattle.findMany({
    columns: { id: true },
    where: eq(schema.caseBattle.status, 'in_progress'),
  })
}

export async function listExpiredWaitingBattleIds(db: Db) {
  const settings = await loadSettings(db)
  return db.query.caseBattle.findMany({
    columns: { id: true },
    where: and(
      eq(schema.caseBattle.status, 'waiting'),
      lt(
        schema.caseBattle.createdAt,
        new Date(Date.now() - settings.waitingTimeoutMs),
      ),
    ),
  })
}

export function canSettleBattle(battle: BattleRow, now = Date.now()) {
  return Boolean(
    battle.startedAt &&
    now - battle.startedAt.getTime() >=
      battle.roundCount * battle.roundDurationMs,
  )
}

export function getBattleRecord(db: Db, battleId: string) {
  return loadBattle(db, battleId)
}

async function countWaitingPublicBattles(db: Db) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.caseBattle)
    .where(
      and(
        eq(schema.caseBattle.status, 'waiting'),
        eq(schema.caseBattle.visibility, 'public'),
      ),
    )
  return row?.count ?? 0
}

export async function seedLobbyRooms(db: Db) {
  const settings = await loadSettings(db)
  if (
    settings.lobbySeederRooms <= 0 ||
    settings.lobbySeederCrateSlugs.length === 0 ||
    !settings.botEnabled ||
    !settings.publicEnabled
  ) {
    return 0
  }

  let resolved: Awaited<ReturnType<typeof resolveCases>>
  try {
    resolved = await resolveCases(db, settings.lobbySeederCrateSlugs, 'USDT')
  } catch {
    return 0
  }
  const house = await findHouse(db)
  const wallet = await ensureWallet(db, house.id, resolved.active.code)
  const open = await countWaitingPublicBattles(db)
  let created = 0
  for (let index = open; index < settings.lobbySeederRooms; index += 1) {
    const battleId = randomUUID()
    const botId = randomUUID()
    try {
      await db.transaction(async (tx) => {
        const [battle] = await tx
          .insert(schema.caseBattle)
          .values({
            cases: resolved.cases,
            createdByUserId: house.id,
            currency: resolved.active.code,
            entryAmount: resolved.entryAmount,
            id: battleId,
            idempotencyKey: `battle-seeder:${randomUUID()}`,
            mode: 'standard',
            rakeBps: settings.rakeBps,
            requestHash: hashGameBetRequest('case_battle_seeder', {
              battleId,
            }),
            roundCount: resolved.cases.length,
            roundDurationMs: settings.roundDurationMs,
            slotCount: 2,
            teamSize: null,
            visibility: 'public',
          })
          .returning()
        if (!battle) {
          throw new Error('Failed to create seeded battle')
        }
        await insertPlayer(tx, {
          battle,
          clientSeed: battlePlayerSeed(),
          isBot: true,
          playerId: botId,
          seat: 0,
          userId: null,
          walletId: wallet.id,
        })
        await debitBot(tx, { battle, playerId: botId, walletId: wallet.id })
      })
      created += 1
    } catch {
      break
    }
  }
  return created
}
