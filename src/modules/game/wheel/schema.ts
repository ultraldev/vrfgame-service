import * as z from 'zod'

import {
  BaseGameBetInput,
  createActiveSeedSchema,
  createRevealedSeedSchema,
  GameHistoryQuery,
} from '@/modules/game/shared-schema'

import { WHEEL_RISKS } from './util'

const Segments = z.union([
  z.literal(10),
  z.literal(20),
  z.literal(30),
  z.literal(40),
  z.literal(50),
])
const Risk = z.enum(WHEEL_RISKS)

export const WheelBetInput = BaseGameBetInput.extend({
  risk: Risk,
  segments: Segments,
})

export type WheelBetRequest = z.infer<typeof WheelBetInput>

export const WheelBetResultSchema = z
  .object({
    multiplierCenti: z.number().int().nonnegative(),
    risk: Risk,
    segmentIndex: z.number().int().nonnegative(),
    segments: Segments,
  })
  .superRefine((result, context) => {
    if (result.segmentIndex >= result.segments) {
      context.addIssue({
        code: 'custom',
        message: 'Wheel segment index is out of range',
        path: ['segmentIndex'],
      })
    }
  })

export type WheelBetResult = z.infer<typeof WheelBetResultSchema>

export { IdempotencyHeaders as WheelBetHeaders } from '@/lib/schemas'

export const WheelHistoryQuery = GameHistoryQuery

export type WheelHistoryFilters = z.infer<typeof WheelHistoryQuery>

export { GameBetParams as WheelBetParams } from '@/modules/game/shared-schema'

export const WheelActiveSeed = createActiveSeedSchema()
const WheelRevealedSeed = createRevealedSeedSchema()
export const WheelSeedRotation = z.object({
  active: WheelActiveSeed,
  revealed: WheelRevealedSeed,
})

export const WheelBet = z.object({
  amount: z.string(),
  balanceAfter: z.string().nullable(),
  clientSeed: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  effectiveMultiplier: z.string(),
  id: z.string(),
  multiplier: z.string(),
  nonce: z.number().int().nonnegative(),
  payout: z.string(),
  payoutCapped: z.boolean(),
  risk: Risk,
  segmentIndex: z.number().int().nonnegative(),
  segments: Segments,
  status: z.literal('settled'),
  theoreticalMultiplier: z.string(),
  won: z.boolean(),
})

export type WheelBetResponse = z.infer<typeof WheelBet>

export const WheelBetList = z.object({
  items: z.array(WheelBet),
  nextCursor: z.string().nullable(),
})

export const WheelVerification = z.object({
  betId: z.string(),
  clientSeed: z.string(),
  expectedSegmentIndex: z.number().int().nonnegative(),
  message: z.string(),
  nonce: z.number().int().nonnegative(),
  risk: Risk,
  segmentIndex: z.number().int().nonnegative(),
  segments: Segments,
  serverSeed: z.string().nullable(),
  serverSeedHash: z.string(),
  valid: z.boolean(),
})

z.globalRegistry.add(WheelActiveSeed, { id: 'WheelActiveSeed' })
z.globalRegistry.add(WheelRevealedSeed, { id: 'WheelRevealedSeed' })
z.globalRegistry.add(WheelSeedRotation, { id: 'WheelSeedRotation' })
z.globalRegistry.add(WheelBet, { id: 'WheelBet' })
z.globalRegistry.add(WheelBetList, { id: 'WheelBetList' })
z.globalRegistry.add(WheelVerification, { id: 'WheelVerification' })
