import { relations, sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { user } from './auth'
import { caseOpen, crate, crateRevision } from './case'
import { currency, wallet } from './wallet'

export interface CaseBattleCaseEntry {
  baseDecimals: number
  basePrice: string
  coverUrl: string | null
  crateId: string
  crateName: string
  crateSlug: string
  crateVersion: number
  index: number
  price: string
  revisionId: string
}

export interface CaseBattleRoundResult {
  crateId: string
  crateSlug: string
  itemId: string
  itemImageUrl: string | null
  itemIndex: number
  itemName: string
  itemRarity: string
  multiplierCenti: number
  revisionId: string
}

export const caseBattleSettings = pgTable(
  'case_battle_settings',
  {
    allowedModes: jsonb('allowed_modes')
      .$type<string[]>()
      .notNull()
      .default(sql`'["standard", "crazy"]'::jsonb`),
    botEnabled: boolean('bot_enabled').notNull().default(false),
    id: text('id').primaryKey().default('default'),
    lobbySeederCrateSlugs: jsonb('lobby_seeder_crate_slugs')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    lobbySeederRooms: integer('lobby_seeder_rooms').notNull().default(0),
    maxRounds: integer('max_rounds').notNull().default(10),
    maxSlots: integer('max_slots').notNull().default(6),
    publicEnabled: boolean('public_enabled').notNull().default(true),
    rakeBps: integer('rake_bps').notNull().default(0),
    roundDurationMs: integer('round_duration_ms').notNull().default(3600),
    spectatorsEnabled: boolean('spectators_enabled').notNull().default(true),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    waitingTimeoutMs: integer('waiting_timeout_ms').notNull().default(600_000),
  },
  (table) => [
    check(
      'case_battle_settings_rake_check',
      sql`${table.rakeBps} >= 0 and ${table.rakeBps} <= 5000`,
    ),
    check(
      'case_battle_settings_slots_check',
      sql`${table.maxSlots} between 2 and 6`,
    ),
    check(
      'case_battle_settings_seeder_check',
      sql`${table.lobbySeederRooms} between 0 and 6`,
    ),
    check(
      'case_battle_settings_rounds_check',
      sql`${table.maxRounds} between 1 and 30`,
    ),
    check(
      'case_battle_settings_duration_check',
      sql`${table.roundDurationMs} between 500 and 20000`,
    ),
    check(
      'case_battle_settings_waiting_check',
      sql`${table.waitingTimeoutMs} between 30000 and 3600000`,
    ),
  ],
)

export const caseBattle = pgTable(
  'case_battle',
  {
    cancelledAt: timestamp('cancelled_at'),
    cases: jsonb('cases').$type<CaseBattleCaseEntry[]>().notNull(),
    clientSeed: text('client_seed'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    createdByUserId: text('created_by_user_id')
      .notNull()
      .references(() => user.id),
    currency: text('currency')
      .notNull()
      .references(() => currency.code),
    entryAmount: bigint('entry_amount', { mode: 'bigint' }).notNull(),
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    inviteToken: text('invite_token'),
    lockedAt: timestamp('locked_at'),
    mode: text('mode').notNull(),
    rakeBps: integer('rake_bps').notNull().default(0),
    requestHash: text('request_hash').notNull(),
    roundCount: integer('round_count').notNull(),
    roundDurationMs: integer('round_duration_ms').notNull(),
    serverSeed: text('server_seed'),
    serverSeedHash: text('server_seed_hash'),
    settledAt: timestamp('settled_at'),
    slotCount: integer('slot_count').notNull(),
    startedAt: timestamp('started_at'),
    status: text('status').notNull().default('waiting'),
    teamSize: integer('team_size'),
    totalPot: bigint('total_pot', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    visibility: text('visibility').notNull().default('public'),
  },
  (table) => [
    check(
      'case_battle_status_check',
      sql`${table.status} in ('waiting', 'locked', 'in_progress', 'settled', 'cancelled')`,
    ),
    check(
      'case_battle_mode_check',
      sql`${table.mode} in ('standard', 'crazy')`,
    ),
    check(
      'case_battle_team_size_check',
      sql`${table.teamSize} is null or ${table.teamSize} in (2, 3)`,
    ),
    check(
      'case_battle_visibility_check',
      sql`${table.visibility} in ('public', 'private')`,
    ),
    check(
      'case_battle_slot_count_check',
      sql`${table.slotCount} between 2 and 6`,
    ),
    check(
      'case_battle_round_count_check',
      sql`${table.roundCount} between 1 and 30`,
    ),
    check('case_battle_entry_amount_check', sql`${table.entryAmount} > 0`),
    check('case_battle_total_pot_check', sql`${table.totalPot} >= 0`),
    check(
      'case_battle_rake_bps_check',
      sql`${table.rakeBps} >= 0 and ${table.rakeBps} <= 5000`,
    ),
    check(
      'case_battle_round_duration_check',
      sql`${table.roundDurationMs} between 500 and 20000`,
    ),
    uniqueIndex('case_battle_invite_token_idx')
      .on(table.inviteToken)
      .where(sql`${table.inviteToken} is not null`),
    uniqueIndex('case_battle_idempotency_idx').on(
      table.createdByUserId,
      table.idempotencyKey,
    ),
    index('case_battle_status_created_idx').on(table.status, table.createdAt),
    index('case_battle_visibility_status_idx').on(
      table.visibility,
      table.status,
    ),
    index('case_battle_created_by_idx').on(table.createdByUserId),
    index('case_battle_currency_idx').on(table.currency),
  ],
)

export const caseBattlePlayer = pgTable(
  'case_battle_player',
  {
    battleId: text('battle_id')
      .notNull()
      .references(() => caseBattle.id, { onDelete: 'cascade' }),
    clientSeed: text('client_seed').notNull(),
    finalValue: bigint('final_value', { mode: 'bigint' }),
    id: text('id').primaryKey(),
    isBot: boolean('is_bot').notNull().default(false),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
    payout: bigint('payout', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    payoutCapped: boolean('payout_capped').notNull().default(false),
    rank: integer('rank'),
    seat: integer('seat').notNull(),
    totalValue: bigint('total_value', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    userId: text('user_id').references(() => user.id),
    walletId: text('wallet_id')
      .notNull()
      .references(() => wallet.id),
  },
  (table) => [
    uniqueIndex('case_battle_player_seat_idx').on(table.battleId, table.seat),
    uniqueIndex('case_battle_player_user_idx')
      .on(table.battleId, table.userId)
      .where(sql`${table.userId} is not null`),
    index('case_battle_player_user_joined_idx').on(
      table.userId,
      table.joinedAt,
    ),
    index('case_battle_player_wallet_idx').on(table.walletId),
    check(
      'case_battle_player_bot_check',
      sql`(${table.isBot} and ${table.userId} is null) or (not ${table.isBot} and ${table.userId} is not null)`,
    ),
    check('case_battle_player_seat_check', sql`${table.seat} >= 0`),
    check(
      'case_battle_player_value_check',
      sql`${table.totalValue} >= 0 and (${table.finalValue} is null or ${table.finalValue} >= 0)`,
    ),
    check('case_battle_player_payout_check', sql`${table.payout} >= 0`),
    check(
      'case_battle_player_rank_check',
      sql`${table.rank} is null or ${table.rank} > 0`,
    ),
  ],
)

export const caseBattleRound = pgTable(
  'case_battle_round',
  {
    battleId: text('battle_id')
      .notNull()
      .references(() => caseBattle.id, { onDelete: 'cascade' }),
    crateId: text('crate_id')
      .notNull()
      .references(() => crate.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    id: text('id').primaryKey(),
    nonce: integer('nonce').notNull(),
    openId: text('open_id').references(() => caseOpen.id),
    playerId: text('player_id')
      .notNull()
      .references(() => caseBattlePlayer.id, { onDelete: 'cascade' }),
    result: jsonb('result').$type<CaseBattleRoundResult>().notNull(),
    revealedAt: timestamp('revealed_at'),
    revisionId: text('revision_id')
      .notNull()
      .references(() => crateRevision.id),
    roundIndex: integer('round_index').notNull(),
    seat: integer('seat').notNull(),
    value: bigint('value', { mode: 'bigint' }).notNull(),
  },
  (table) => [
    uniqueIndex('case_battle_round_cell_idx').on(
      table.battleId,
      table.roundIndex,
      table.seat,
    ),
    index('case_battle_round_reveal_idx').on(
      table.battleId,
      table.roundIndex,
      table.revealedAt,
    ),
    index('case_battle_round_player_idx').on(table.playerId),
    index('case_battle_round_crate_idx').on(table.crateId),
    index('case_battle_round_revision_idx').on(table.revisionId),
    index('case_battle_round_open_idx').on(table.openId),
    check('case_battle_round_value_check', sql`${table.value} >= 0`),
    check(
      'case_battle_round_index_check',
      sql`${table.roundIndex} >= 0 and ${table.seat} >= 0 and ${table.nonce} >= 0`,
    ),
  ],
)

export const caseBattleRelations = relations(caseBattle, ({ many, one }) => ({
  createdBy: one(user, {
    fields: [caseBattle.createdByUserId],
    references: [user.id],
  }),
  currency: one(currency, {
    fields: [caseBattle.currency],
    references: [currency.code],
  }),
  players: many(caseBattlePlayer),
  rounds: many(caseBattleRound),
}))

export const caseBattlePlayerRelations = relations(
  caseBattlePlayer,
  ({ many, one }) => ({
    battle: one(caseBattle, {
      fields: [caseBattlePlayer.battleId],
      references: [caseBattle.id],
    }),
    rounds: many(caseBattleRound),
    user: one(user, {
      fields: [caseBattlePlayer.userId],
      references: [user.id],
    }),
    wallet: one(wallet, {
      fields: [caseBattlePlayer.walletId],
      references: [wallet.id],
    }),
  }),
)

export const caseBattleRoundRelations = relations(
  caseBattleRound,
  ({ one }) => ({
    battle: one(caseBattle, {
      fields: [caseBattleRound.battleId],
      references: [caseBattle.id],
    }),
    crate: one(crate, {
      fields: [caseBattleRound.crateId],
      references: [crate.id],
    }),
    open: one(caseOpen, {
      fields: [caseBattleRound.openId],
      references: [caseOpen.id],
    }),
    player: one(caseBattlePlayer, {
      fields: [caseBattleRound.playerId],
      references: [caseBattlePlayer.id],
    }),
    revision: one(crateRevision, {
      fields: [caseBattleRound.revisionId],
      references: [crateRevision.id],
    }),
  }),
)
