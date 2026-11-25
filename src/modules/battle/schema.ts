import * as z from 'zod'

import {
  BATTLE_MAX_ROUNDS,
  BATTLE_MAX_SLOTS,
  BATTLE_MIN_ROUNDS,
  BATTLE_MIN_SLOTS,
  BATTLE_MODES,
  BATTLE_STATUSES,
  BATTLE_VISIBILITIES,
} from './engine'

const BooleanQuery = z.preprocess((value) => {
  if (value === 'true') {
    return true
  }
  if (value === 'false') {
    return false
  }
  return value
}, z.boolean().optional())

const BattleCase = z.object({
  coverUrl: z.string().nullable(),
  index: z.number().int().nonnegative(),
  name: z.string(),
  price: z.string(),
  slug: z.string(),
})

const BattlePlayer = z.object({
  avatarUrl: z.string().nullable(),
  isBot: z.boolean(),
  name: z.string(),
  payout: z.string(),
  payoutCapped: z.boolean(),
  rank: z.number().int().positive().nullable(),
  seat: z.number().int().nonnegative(),
  totalValue: z.string(),
  userId: z.string().nullable(),
})

const BattleRound = z.object({
  itemId: z.string(),
  itemImageUrl: z.string().nullable(),
  itemIndex: z.number().int().nonnegative(),
  itemName: z.string(),
  itemRarity: z.string(),
  multiplier: z.string(),
  revealedAt: z.iso.datetime(),
  roundIndex: z.number().int().nonnegative(),
  seat: z.number().int().nonnegative(),
  value: z.string(),
})

export const BattleSummary = z.object({
  cases: z.array(BattleCase),
  createdAt: z.iso.datetime(),
  createdByUserId: z.string(),
  currency: z.string(),
  decimals: z.number().int(),
  entryAmount: z.string(),
  filledSeats: z.number().int().nonnegative(),
  group: z.boolean(),
  id: z.string(),
  mode: z.enum(BATTLE_MODES),
  players: z.array(BattlePlayer),
  roundCount: z.number().int().positive(),
  status: z.enum(BATTLE_STATUSES),
  teamSize: z.number().int().positive().nullable(),
  totalPot: z.string(),
  visibility: z.enum(BATTLE_VISIBILITIES),
})

export const BattleSnapshot = BattleSummary.extend({
  clientSeed: z.string().nullable(),
  inviteToken: z.string().nullable(),
  lockedAt: z.iso.datetime().nullable(),
  rakeBps: z.number().int().nonnegative(),
  roundDurationMs: z.number().int().positive(),
  rounds: z.array(BattleRound),
  serverSeed: z.string().nullable(),
  serverSeedHash: z.string().nullable(),
  settledAt: z.iso.datetime().nullable(),
  slotCount: z.number().int().min(BATTLE_MIN_SLOTS).max(BATTLE_MAX_SLOTS),
  startedAt: z.iso.datetime().nullable(),
})

export const BattleList = z.object({
  items: z.array(BattleSummary),
  nextCursor: z.string().nullable(),
})

export const BattleSettings = z.object({
  allowedModes: z.array(z.enum(BATTLE_MODES)),
  botEnabled: z.boolean(),
  lobbySeederCrateSlugs: z.array(z.string()),
  lobbySeederRooms: z.number().int().nonnegative(),
  maxRounds: z.number().int().positive(),
  maxSlots: z.number().int().positive(),
  publicEnabled: z.boolean(),
  rakeBps: z.number().int().nonnegative(),
  roundDurationMs: z.number().int().positive(),
  spectatorsEnabled: z.boolean(),
  waitingTimeoutMs: z.number().int().positive(),
})

export const BattleVerificationRound = z.object({
  expectedItemIndex: z.number().int().nonnegative(),
  itemIndex: z.number().int().nonnegative(),
  nonce: z.number().int().nonnegative(),
  revisionId: z.string(),
  roundIndex: z.number().int().nonnegative(),
  seat: z.number().int().nonnegative(),
  valid: z.boolean(),
})

export const BattleVerification = z.object({
  battleId: z.string(),
  clientSeed: z.string(),
  message: z.string(),
  rounds: z.array(BattleVerificationRound),
  seatClientSeeds: z.array(z.string()),
  serverSeed: z.string().nullable(),
  serverSeedHash: z.string(),
  slotCount: z.number().int().positive(),
  valid: z.boolean(),
})

export const BattleIdParams = z.object({
  battleId: z.uuid(),
})

export const CreateBattleInput = z.object({
  clientSeed: z.string().trim().min(1).max(128).optional(),
  crateSlugs: z
    .array(z.string().trim().min(1).max(64))
    .min(BATTLE_MIN_ROUNDS)
    .max(BATTLE_MAX_ROUNDS),
  currency: z.string().trim().min(1).max(16).optional(),
  fillWithBots: z.boolean().default(false),
  group: z.boolean().default(false),
  mode: z.enum(BATTLE_MODES),
  slotCount: z.number().int().min(BATTLE_MIN_SLOTS).max(BATTLE_MAX_SLOTS),
  teamSize: z.union([z.literal(2), z.literal(3)]).optional(),
  visibility: z.enum(BATTLE_VISIBILITIES).default('public'),
})

export { IdempotencyHeaders as BattleHeaders } from '@/lib/schemas'

export const JoinBattleInput = z.object({
  clientSeed: z.string().trim().min(1).max(128).optional(),
  inviteToken: z.string().trim().min(1).max(128).optional(),
  seat: z
    .number()
    .int()
    .nonnegative()
    .max(BATTLE_MAX_SLOTS - 1)
    .optional(),
})

export const MoveBattleSeatInput = z.object({
  seat: z
    .number()
    .int()
    .nonnegative()
    .max(BATTLE_MAX_SLOTS - 1),
})

export const BattleBotInput = z.object({
  seat: z
    .number()
    .int()
    .nonnegative()
    .max(BATTLE_MAX_SLOTS - 1),
})

export const BattleTransitionInput = z.object({
  status: z.enum(['cancelled', 'locked']),
})

export const BattleWatchInput = z.object({
  battleId: z.uuid(),
  inviteToken: z.string().trim().min(1).max(128).optional(),
})

export const BattleViewQuery = z.object({
  inviteToken: z.string().trim().min(1).max(128).optional(),
})

export const BattleListQuery = z.object({
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  mine: BooleanQuery,
  mode: z.enum(BATTLE_MODES).optional(),
  status: z.enum(BATTLE_STATUSES).optional(),
})

export type BattleListFilters = z.infer<typeof BattleListQuery>
export type CreateBattleRequest = z.infer<typeof CreateBattleInput>
export type JoinBattleRequest = z.infer<typeof JoinBattleInput>

z.globalRegistry.add(BattleSummary, { id: 'BattleSummary' })
z.globalRegistry.add(BattleSnapshot, { id: 'BattleSnapshot' })
z.globalRegistry.add(BattleList, { id: 'BattleList' })
z.globalRegistry.add(BattleSettings, { id: 'BattleSettings' })
z.globalRegistry.add(BattleVerification, { id: 'BattleVerification' })
