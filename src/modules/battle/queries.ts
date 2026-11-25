import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import { notFound } from '@/lib/domain-errors'
import { decryptSeed } from '@/lib/seed-cipher'

import type { BattleListFilters } from './schema'
import { battleSnapshot, battleSummary } from './snapshot'
import type { BattlePlayerView } from './snapshot'
import { battleSettings, DEFAULT_BATTLE_SETTINGS } from './util'

type BattleRow = typeof schema.caseBattle.$inferSelect

const ACTIVE_BATTLE_STATUSES = ['waiting', 'locked', 'in_progress'] as const

export async function loadSettings(db: Db) {
  const row = await db.query.caseBattleSettings.findFirst({
    where: eq(schema.caseBattleSettings.id, 'default'),
  })
  return row ? battleSettings(row) : { ...DEFAULT_BATTLE_SETTINGS }
}

export async function loadBattle(db: Db, battleId: string) {
  const battle = await db.query.caseBattle.findFirst({
    where: eq(schema.caseBattle.id, battleId),
  })
  if (!battle) {
    throw notFound('Battle not found')
  }
  return battle
}

export async function loadPlayers(
  db: Db,
  battleId: string,
): Promise<BattlePlayerView[]> {
  const rows = await db
    .select({
      player: schema.caseBattlePlayer,
      user: { image: schema.user.image, name: schema.user.name },
    })
    .from(schema.caseBattlePlayer)
    .leftJoin(schema.user, eq(schema.user.id, schema.caseBattlePlayer.userId))
    .where(eq(schema.caseBattlePlayer.battleId, battleId))
    .orderBy(asc(schema.caseBattlePlayer.seat))
  return rows.map((row) => {
    const user = row.user
    return {
      player: row.player,
      user:
        user && user.name !== null
          ? { image: user.image, name: user.name }
          : null,
    }
  })
}

export function loadAllRounds(db: Db, battleId: string) {
  return db.query.caseBattleRound.findMany({
    orderBy: [
      asc(schema.caseBattleRound.roundIndex),
      asc(schema.caseBattleRound.seat),
    ],
    where: eq(schema.caseBattleRound.battleId, battleId),
  })
}

/** Loads seats for many battles in one query, grouped by battle id. */
async function loadPlayersByBattle(db: Db, battleIds: string[]) {
  const grouped = new Map<string, BattlePlayerView[]>()
  if (battleIds.length === 0) {
    return grouped
  }
  const rows = await db
    .select({
      player: schema.caseBattlePlayer,
      user: { image: schema.user.image, name: schema.user.name },
    })
    .from(schema.caseBattlePlayer)
    .leftJoin(schema.user, eq(schema.user.id, schema.caseBattlePlayer.userId))
    .where(inArray(schema.caseBattlePlayer.battleId, battleIds))
    .orderBy(
      asc(schema.caseBattlePlayer.battleId),
      asc(schema.caseBattlePlayer.seat),
    )
  for (const row of rows) {
    const user = row.user
    const view: BattlePlayerView = {
      player: row.player,
      user:
        user && user.name !== null
          ? { image: user.image, name: user.name }
          : null,
    }
    const existing = grouped.get(row.player.battleId)
    if (existing) {
      existing.push(view)
    } else {
      grouped.set(row.player.battleId, [view])
    }
  }
  return grouped
}

/** Resolves the decimals of many currencies in one query. */
async function loadCurrencyDecimalsByCode(db: Db, codes: string[]) {
  const unique = [...new Set(codes)]
  const decimals = new Map<string, number>()
  if (unique.length === 0) {
    return decimals
  }
  const rows = await db
    .select({ code: schema.currency.code, decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(inArray(schema.currency.code, unique))
  for (const row of rows) {
    decimals.set(row.code, row.decimals)
  }
  return decimals
}

async function loadCurrencyDecimals(db: Db, currency: string) {
  const active = await findCurrency(db, currency)
  return active.decimals
}

async function isParticipant(db: Db, battleId: string, userId?: string) {
  if (!userId) {
    return false
  }
  const player = await db.query.caseBattlePlayer.findFirst({
    columns: { id: true },
    where: and(
      eq(schema.caseBattlePlayer.battleId, battleId),
      eq(schema.caseBattlePlayer.userId, userId),
    ),
  })
  return Boolean(player)
}

export async function assertVisible(
  db: Db,
  battle: BattleRow,
  viewerUserId?: string,
  inviteToken?: string,
) {
  if (battle.visibility === 'public') {
    return
  }
  if (battle.createdByUserId === viewerUserId) {
    return
  }
  if (await isParticipant(db, battle.id, viewerUserId)) {
    return
  }
  if (battle.inviteToken && battle.inviteToken === inviteToken) {
    return
  }
  throw notFound('Battle not found')
}

export async function snapshotForBattle(
  db: Db,
  config: AppConfig,
  battle: BattleRow,
  viewerUserId?: string,
) {
  const [players, rounds, decimals] = await Promise.all([
    loadPlayers(db, battle.id),
    loadAllRounds(db, battle.id),
    loadCurrencyDecimals(db, battle.currency),
  ])
  const participant = players.some(
    (entry) => entry.player.userId === viewerUserId,
  )
  return battleSnapshot({
    battle,
    clientSeed: battle.clientSeed,
    decimals,
    inviteToken:
      participant || battle.createdByUserId === viewerUserId
        ? battle.inviteToken
        : null,
    players,
    rounds: rounds.filter((round) => round.revealedAt !== null),
    serverSeed:
      battle.status === 'settled' && battle.serverSeed
        ? decryptSeed(battle.serverSeed, config)
        : null,
  })
}

async function snapshotWithoutAudience(
  db: Db,
  config: AppConfig,
  battle: BattleRow,
) {
  const [players, rounds, decimals] = await Promise.all([
    loadPlayers(db, battle.id),
    loadAllRounds(db, battle.id),
    loadCurrencyDecimals(db, battle.currency),
  ])
  return battleSnapshot({
    battle,
    clientSeed: battle.clientSeed,
    decimals,
    inviteToken: null,
    players,
    rounds: rounds.filter((round) => round.revealedAt !== null),
    serverSeed:
      battle.status === 'settled' && battle.serverSeed
        ? decryptSeed(battle.serverSeed, config)
        : null,
  })
}

export function getBattleSettings(db: Db) {
  return loadSettings(db)
}

export async function getBattle(
  db: Db,
  config: AppConfig,
  battleId: string,
  viewerUserId?: string,
  inviteToken?: string,
) {
  const battle = await loadBattle(db, battleId)
  await assertVisible(db, battle, viewerUserId, inviteToken)
  return snapshotForBattle(db, config, battle, viewerUserId)
}

export async function getRoomSnapshot(
  db: Db,
  config: AppConfig,
  battleId: string,
) {
  return snapshotWithoutAudience(db, config, await loadBattle(db, battleId))
}

export async function listBattles(
  db: Db,
  viewerUserId: string | undefined,
  query: BattleListFilters,
) {
  const filters: SQL[] = []
  if (query.mine) {
    if (!viewerUserId) {
      return { items: [], nextCursor: null }
    }
    filters.push(
      sql`exists (
        select 1 from ${schema.caseBattlePlayer}
        where ${schema.caseBattlePlayer.battleId} = ${schema.caseBattle.id}
          and ${schema.caseBattlePlayer.userId} = ${viewerUserId}
      )`,
    )
  } else {
    filters.push(eq(schema.caseBattle.visibility, 'public'))
  }
  if (query.status) {
    filters.push(eq(schema.caseBattle.status, query.status))
  } else if (!query.mine) {
    filters.push(inArray(schema.caseBattle.status, [...ACTIVE_BATTLE_STATUSES]))
  }
  if (query.mode) {
    filters.push(eq(schema.caseBattle.mode, query.mode))
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    const cursorCondition = or(
      lt(schema.caseBattle.createdAt, new Date(cursor.createdAt)),
      and(
        eq(schema.caseBattle.createdAt, new Date(cursor.createdAt)),
        lt(schema.caseBattle.id, cursor.id),
      ),
    )
    if (cursorCondition) {
      filters.push(cursorCondition)
    }
  }

  const rows = await db.query.caseBattle.findMany({
    limit: query.limit + 1,
    orderBy: [desc(schema.caseBattle.createdAt), desc(schema.caseBattle.id)],
    where: and(...filters),
  })
  const { nextCursor, page } = pageFromRows(rows, query.limit)
  // One query per collection instead of two per row: the previous version ran
  // `loadPlayers` and `loadCurrencyDecimals` inside a map, so a 100-row page cost
  // 201 round trips.
  const [playersByBattle, decimalsByCurrency] = await Promise.all([
    loadPlayersByBattle(
      db,
      page.map((battle) => battle.id),
    ),
    loadCurrencyDecimalsByCode(
      db,
      page.map((battle) => battle.currency),
    ),
  ])
  return {
    items: page.map((battle) =>
      battleSummary(
        battle,
        playersByBattle.get(battle.id) ?? [],
        decimalsByCurrency.get(battle.currency) ?? 2,
      ),
    ),
    nextCursor,
  }
}
