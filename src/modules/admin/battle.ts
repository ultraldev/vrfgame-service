import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { and, desc, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { domainError } from '@/lib/domain-errors'
import { formatAmount } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'
import {
  BATTLE_MAX_ROUNDS,
  BATTLE_MAX_SLOTS,
  BATTLE_MODES,
  BATTLE_STATUSES,
} from '@/modules/battle/engine'
import {
  publishBattleChanged,
  publishBattleLobbyChanged,
} from '@/modules/battle/realtime'
import { BattleSnapshot } from '@/modules/battle/schema'
import {
  expireBattle,
  getBattleSettings,
  getRoomSnapshot,
} from '@/modules/battle/service'

import { AdminPageQuery, pageOffset } from './common'

const PREFIX = `${API_PREFIX}/admin/battles`
const Id = z.string().trim().min(1).max(256)
const failures = resourceFailures
const BattleMode = z.enum(BATTLE_MODES)
const BattleStatus = z.enum(BATTLE_STATUSES)
const BattleVisibility = z.enum(['public', 'private'])

export const AdminBattleSettings = z.object({
  allowedModes: z.array(z.enum(BATTLE_MODES)),
  botEnabled: z.boolean(),
  lobbySeederCrateSlugs: z.array(z.string()),
  lobbySeederRooms: z.number().int().nonnegative(),
  maxRounds: z.number().int().min(1).max(BATTLE_MAX_ROUNDS),
  maxSlots: z.number().int().min(2).max(BATTLE_MAX_SLOTS),
  publicEnabled: z.boolean(),
  rakeBps: z.number().int().nonnegative(),
  roundDurationMs: z.number().int().min(500).max(20_000),
  spectatorsEnabled: z.boolean(),
  waitingTimeoutMs: z.number().int().min(30_000).max(3_600_000),
})

export const AdminUpdateBattleSettings = AdminBattleSettings.partial().refine(
  (input) => Object.values(input).some((value) => value !== undefined),
  { message: 'At least one field is required' },
)

export const AdminBattlesQuery = AdminPageQuery.extend({
  status: z.enum(BATTLE_STATUSES).optional(),
  userId: z.string().trim().min(1).max(256).optional(),
  visibility: z.enum(['public', 'private']).optional(),
})

export const AdminBattle = z.object({
  createdAt: z.iso.datetime(),
  createdByUserId: z.string(),
  currency: z.string(),
  decimals: z.number().int(),
  entryAmount: z.string(),
  filledSeats: z.number().int().nonnegative(),
  id: z.string(),
  mode: z.enum(BATTLE_MODES),
  roundCount: z.number().int().positive(),
  slotCount: z.number().int().positive(),
  status: z.enum(BATTLE_STATUSES),
  totalPot: z.string(),
  visibility: z.enum(['public', 'private']),
})

export const AdminBattleList = z.object({
  items: z.array(AdminBattle),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminBattleParams = z.object({
  battleId: Id,
})

z.globalRegistry.add(AdminBattleSettings, { id: 'AdminBattleSettings' })
z.globalRegistry.add(AdminBattle, { id: 'AdminBattle' })
z.globalRegistry.add(AdminBattleList, { id: 'AdminBattleList' })

async function updateSettings(
  db: Db,
  input: z.infer<typeof AdminUpdateBattleSettings>,
) {
  const current = await getBattleSettings(db)
  const next = { ...current, ...input }
  if (next.allowedModes.length === 0) {
    throw domainError(400, 'At least one battle mode is required')
  }
  if (next.maxSlots < 2 || next.maxSlots > BATTLE_MAX_SLOTS) {
    throw domainError(400, 'maxSlots is out of range')
  }
  if (next.maxRounds < 1 || next.maxRounds > BATTLE_MAX_ROUNDS) {
    throw domainError(400, 'maxRounds is out of range')
  }
  const [row] = await db
    .insert(schema.caseBattleSettings)
    .values({ id: 'default', ...next })
    .onConflictDoUpdate({
      set: { ...next, updatedAt: new Date() },
      target: schema.caseBattleSettings.id,
    })
    .returning()
  if (!row) {
    throw new Error('Failed to update battle settings')
  }
  return {
    allowedModes: row.allowedModes.filter(
      (mode): mode is (typeof BATTLE_MODES)[number] =>
        BATTLE_MODES.some((allowed) => allowed === mode),
    ),
    botEnabled: row.botEnabled,
    lobbySeederCrateSlugs: row.lobbySeederCrateSlugs,
    lobbySeederRooms: row.lobbySeederRooms,
    maxRounds: row.maxRounds,
    maxSlots: row.maxSlots,
    publicEnabled: row.publicEnabled,
    rakeBps: row.rakeBps,
    roundDurationMs: row.roundDurationMs,
    spectatorsEnabled: row.spectatorsEnabled,
    waitingTimeoutMs: row.waitingTimeoutMs,
  }
}

async function listBattles(db: Db, query: z.infer<typeof AdminBattlesQuery>) {
  const filters: SQL[] = []
  if (query.status) {
    filters.push(eq(schema.caseBattle.status, query.status))
  }
  if (query.visibility) {
    filters.push(eq(schema.caseBattle.visibility, query.visibility))
  }
  if (query.userId) {
    filters.push(
      sql`exists (
        select 1 from ${schema.caseBattlePlayer}
        where ${schema.caseBattlePlayer.battleId} = ${schema.caseBattle.id}
          and ${schema.caseBattlePlayer.userId} = ${query.userId}
      )`,
    )
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        playerCount: sql<number>`(
          select count(*)::int
          from ${schema.caseBattlePlayer}
          where ${schema.caseBattlePlayer.battleId} = ${schema.caseBattle.id}
        )`,
        row: schema.caseBattle,
      })
      .from(schema.caseBattle)
      .where(where)
      .orderBy(desc(schema.caseBattle.createdAt))
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.caseBattle)
      .where(where),
  ])
  const currencies = await db.query.currency.findMany({
    columns: { code: true, decimals: true },
  })
  const decimals = new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )
  return {
    items: rows.map(({ playerCount, row }) => {
      const scale = decimals.get(row.currency) ?? 0
      return {
        createdAt: row.createdAt.toISOString(),
        createdByUserId: row.createdByUserId,
        currency: row.currency,
        decimals: scale,
        entryAmount: formatAmount(row.entryAmount, scale),
        filledSeats: playerCount,
        id: row.id,
        mode: BattleMode.parse(row.mode),
        roundCount: row.roundCount,
        slotCount: row.slotCount,
        status: BattleStatus.parse(row.status),
        totalPot: formatAmount(row.totalPot, scale),
        visibility: BattleVisibility.parse(row.visibility),
      }
    }),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

async function cancelBattle(fastify: FastifyInstance, battleId: string) {
  const row = await fastify.db.query.caseBattle.findFirst({
    columns: { status: true },
    where: eq(schema.caseBattle.id, battleId),
  })
  if (!row) {
    throw domainError(404, 'Battle not found')
  }
  if (row.status !== 'waiting') {
    throw domainError(409, 'Only a waiting battle can be cancelled')
  }
  const cancelled = await expireBattle(fastify.db, battleId)
  if (!cancelled) {
    throw domainError(409, 'Only a waiting battle can be cancelled')
  }
  await publishBattleChanged(
    fastify.redis,
    fastify.db,
    fastify.config,
    fastify.log,
    battleId,
  )
  const snapshot = await getRoomSnapshot(fastify.db, fastify.config, battleId)
  return snapshot
}

export function registerAdminBattleRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: () => getBattleSettings(fastify.db),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetBattleSettings',
      response: { 200: AdminBattleSettings, ...failures },
    },
    url: `${PREFIX}/settings`,
  })

  app.route({
    handler: async (request) => {
      const settings = await updateSettings(fastify.db, request.body)
      await publishBattleLobbyChanged(fastify.redis, fastify.log)
      return settings
    },
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateBattleSettings,
      operationId: 'adminUpdateBattleSettings',
      response: { 200: AdminBattleSettings, ...failures },
    },
    url: `${PREFIX}/settings`,
  })

  app.route({
    handler: (request) => listBattles(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetBattles',
      querystring: AdminBattlesQuery,
      response: { 200: AdminBattleList, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) =>
      getRoomSnapshot(fastify.db, fastify.config, request.params.battleId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetBattle',
      params: AdminBattleParams,
      response: {
        200: BattleSnapshot,
        ...failures,
      },
    },
    url: `${PREFIX}/:battleId`,
  })

  app.route({
    handler: (request) => cancelBattle(fastify, request.params.battleId),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminCancelBattle',
      params: AdminBattleParams,
      response: {
        200: BattleSnapshot,
        ...failures,
      },
    },
    url: `${PREFIX}/:battleId/cancellations`,
  })
}
