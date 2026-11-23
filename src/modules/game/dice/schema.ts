import * as z from 'zod'

import {
  BaseGameBetInput,
  createActiveSeedSchema,
  createRevealedSeedSchema,
  GameHistoryQuery,
} from '@/modules/game/shared-schema'

import { DICE_DIRECTIONS, DICE_MAX_TARGET, DICE_MIN_TARGET } from './util'

const Direction = z.enum(DICE_DIRECTIONS)

export const DiceBetInput = BaseGameBetInput.extend({
  direction: Direction,
  target: z.number().int().min(DICE_MIN_TARGET).max(DICE_MAX_TARGET),
})

export type DiceBetRequest = z.infer<typeof DiceBetInput>

export const DiceBetResultSchema = z.object({
  direction: Direction,
  outcomeMatched: z.boolean(),
  roll: z.number().int().nonnegative(),
  target: z.number().int().min(DICE_MIN_TARGET).max(DICE_MAX_TARGET),
})

export type DiceBetResult = z.infer<typeof DiceBetResultSchema>

export { IdempotencyHeaders as DiceBetHeaders } from '@/lib/schemas'

export const DiceHistoryQuery = GameHistoryQuery

export type DiceHistoryFilters = z.infer<typeof DiceHistoryQuery>

export { GameBetParams as DiceBetParams } from '@/modules/game/shared-schema'

export const DiceActiveSeed = createActiveSeedSchema()
const DiceRevealedSeed = createRevealedSeedSchema()

export const DiceSeedRotation = z.object({
  active: DiceActiveSeed,
  revealed: DiceRevealedSeed,
})

export const DiceBet = z.object({
  amount: z.string(),
  balanceAfter: z.string().nullable(),
  clientSeed: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  direction: Direction,
  id: z.string(),
  nonce: z.number().int().nonnegative(),
  outcomeMatched: z.boolean(),
  payout: z.string(),
  roll: z.string(),
  status: z.literal('settled'),
  target: z.number().int(),
  won: z.boolean(),
})

export type DiceBetResponse = z.infer<typeof DiceBet>

export const DiceBetList = z.object({
  items: z.array(DiceBet),
  nextCursor: z.string().nullable(),
})

export const DiceVerification = z.object({
  betId: z.string(),
  clientSeed: z.string(),
  expectedRoll: z.string(),
  message: z.string(),
  nonce: z.number().int().nonnegative(),
  roll: z.string(),
  serverSeed: z.string().nullable(),
  serverSeedHash: z.string(),
  valid: z.boolean(),
})

z.globalRegistry.add(DiceActiveSeed, { id: 'DiceActiveSeed' })
z.globalRegistry.add(DiceRevealedSeed, { id: 'DiceRevealedSeed' })
z.globalRegistry.add(DiceSeedRotation, { id: 'DiceSeedRotation' })
z.globalRegistry.add(DiceBet, { id: 'DiceBet' })
z.globalRegistry.add(DiceBetList, { id: 'DiceBetList' })
z.globalRegistry.add(DiceVerification, { id: 'DiceVerification' })
