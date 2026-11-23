import * as z from 'zod'

export const BaseGameBetInput = z.object({
  amount: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^\d+(?:\.\d+)?$/u),
  clientSeed: z.string().trim().min(1).max(128),
  currency: z.string().trim().min(1).max(16).optional(),
})

export const GameHistoryQuery = z.object({
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

export const GameBetParams = z.object({
  betId: z.uuid(),
})

export function createActiveSeedSchema() {
  return z.object({
    nextNonce: z.number().int().nonnegative(),
    seedId: z.string(),
    serverSeedHash: z.string(),
  })
}

export function createRevealedSeedSchema() {
  return z.object({
    nonce: z.number().int().nonnegative(),
    seedId: z.string(),
    serverSeed: z.string(),
    serverSeedHash: z.string(),
  })
}
