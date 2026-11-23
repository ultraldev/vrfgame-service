import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { conflict, notFound } from '@/lib/domain-errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { decryptSeed, encryptSeed } from '@/lib/seed-cipher'
import type { WalletTransaction } from '@/modules/wallet/ledger'

export interface ActiveSeed {
  nextNonce: number
  seedId: string
  serverSeedHash: string
}

export interface ConsumedSeed {
  nonce: number
  seedId: string
  serverSeed: string
  serverSeedHash: string
}

const UINT32_RANGE = 0x1_00_00_00_00

/**
 * Version of the provably-fair mapping.
 *
 * Version 1 scaled a uint32 by a float, which is biased for bounds that do not
 * divide 2^32. Version 2 uses rejection sampling. Bets record the version they
 * were settled with so an already-recorded outcome can still be reproduced;
 * new bets always use the current version.
 */
export const FAIRNESS_ALGORITHM_VERSION = 2
/**
 * Number of complete `bound`-sized buckets in the uint32 range. Values at or
 * above `bucketCount * bound` are discarded so every bucket is equally likely;
 * the naive `uint32 / 2^32 * bound` mapping is measurably biased for most
 * bounds and this value feeds shuffled mine boards.
 */
function rejectionLimit(bound: number) {
  return UINT32_RANGE - (UINT32_RANGE % bound)
}

export function hashServerSeed(serverSeed: string) {
  return createHash('sha256').update(serverSeed).digest('hex')
}

/** Dice outcome in basis points: 0.00 through 99.99. */
export const DICE_ROLL_BOUND = 10_000

/** Version-1 dice roll, kept only to verify bets settled before version 2. */
export function legacyRoll(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
) {
  const digest = createHmac('sha256', serverSeed)
    .update(`${clientSeed}:${nonce}`)
    .digest('hex')
  const uint32 = Number.parseInt(digest.slice(0, 8), 16)
  return Math.floor((uint32 / UINT32_RANGE) * DICE_ROLL_BOUND)
}

/** Version-1 ranged draw: biased float mapping kept for legacy verification. */
export function legacyRangedInt(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  cursor: number,
  bound: number,
) {
  const digest = createHmac('sha256', serverSeed)
    .update(`${clientSeed}:${nonce}:${cursor}`)
    .digest('hex')
  const uint32 = Number.parseInt(digest.slice(0, 8), 16)
  return Math.floor((uint32 / UINT32_RANGE) * bound)
}

/**
 * Dice roll for the version recorded on the bet. Verification passes the stored
 * version so a historical result stays reproducible after the mapping changes.
 */
export function roll(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  algorithmVersion = FAIRNESS_ALGORITHM_VERSION,
) {
  if (algorithmVersion < FAIRNESS_ALGORITHM_VERSION) {
    return legacyRoll(serverSeed, clientSeed, nonce)
  }
  const limit = rejectionLimit(DICE_ROLL_BOUND)
  for (let attempt = 0; ; attempt += 1) {
    const digest = createHmac('sha256', serverSeed)
      .update(`${clientSeed}:${nonce}:${attempt}`)
      .digest('hex')
    const uint32 = Number.parseInt(digest.slice(0, 8), 16)
    // Same unbiased mapping as `pfRangedInt`: 10000 does not divide 2^32, so a
    // float scaling would make the lowest outcomes slightly more likely.
    if (uint32 < limit) {
      return uint32 % DICE_ROLL_BOUND
    }
  }
}

export function pfUint32(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  cursor: number,
) {
  const digest = createHmac('sha256', serverSeed)
    .update(`${clientSeed}:${nonce}:${cursor}`)
    .digest('hex')
  return Number.parseInt(digest.slice(0, 8), 16)
}

export function pfRangedInt(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  cursor: number,
  bound: number,
  algorithmVersion = FAIRNESS_ALGORITHM_VERSION,
) {
  if (algorithmVersion < FAIRNESS_ALGORITHM_VERSION) {
    return legacyRangedInt(serverSeed, clientSeed, nonce, cursor, bound)
  }
  if (!Number.isSafeInteger(bound) || bound <= 0) {
    throw new Error('Random bound must be a positive integer')
  }
  if (bound === 1) {
    return 0
  }
  const limit = rejectionLimit(bound)
  for (let attempt = 0; ; attempt += 1) {
    // Each rejection costs another HMAC; the loop terminates with probability
    // 1 and the retry cursor keeps the draw deterministic and verifiable.
    const value = pfUint32(serverSeed, clientSeed, nonce, cursor + attempt)
    if (value < limit) {
      return value % bound
    }
  }
}

async function lockUserGameSeed(
  tx: WalletTransaction,
  userId: string,
  gameId: string,
) {
  await advisoryLock(tx, LOCK_KEYS.fairness(userId, gameId))
}

async function createActiveSeed(
  tx: WalletTransaction,
  config: AppConfig,
  userId: string,
  gameId: string,
) {
  const serverSeed = randomBytes(32).toString('hex')

  const [created] = await tx
    .insert(schema.fairnessSeed)
    .values({
      gameId,
      id: randomUUID(),
      nonce: 0,
      serverSeed: encryptSeed(serverSeed, config),
      serverSeedHash: hashServerSeed(serverSeed),
      status: 'active',
      userId,
    })
    .returning()

  if (!created) {
    throw new Error('Failed to create fairness seed')
  }

  return created
}

export async function getOrCreateActiveSeed(
  db: Db,
  config: AppConfig,
  userId: string,
  gameId: string,
) {
  const active = await db.transaction(async (tx) => {
    await lockUserGameSeed(tx, userId, gameId)
    const existing = await tx.query.fairnessSeed.findFirst({
      where: and(
        eq(schema.fairnessSeed.userId, userId),
        eq(schema.fairnessSeed.gameId, gameId),
        eq(schema.fairnessSeed.status, 'active'),
      ),
    })

    return existing ?? createActiveSeed(tx, config, userId, gameId)
  })

  return {
    nextNonce: active.nonce,
    seedId: active.id,
    serverSeedHash: active.serverSeedHash,
  } satisfies ActiveSeed
}

export async function consumeNonceInTransaction(
  tx: WalletTransaction,
  config: AppConfig,
  userId: string,
  gameId: string,
) {
  await lockUserGameSeed(tx, userId, gameId)
  const [active] = await tx
    .select()
    .from(schema.fairnessSeed)
    .where(
      and(
        eq(schema.fairnessSeed.userId, userId),
        eq(schema.fairnessSeed.gameId, gameId),
        eq(schema.fairnessSeed.status, 'active'),
      ),
    )
    .for('update')
  const seed = active ?? (await createActiveSeed(tx, config, userId, gameId))
  const { nonce } = seed
  const [updated] = await tx
    .update(schema.fairnessSeed)
    .set({ nonce: nonce + 1 })
    .where(eq(schema.fairnessSeed.id, seed.id))
    .returning()

  if (!updated) {
    throw new Error('Failed to advance fairness seed')
  }

  return {
    nonce,
    seedId: updated.id,
    serverSeed: decryptSeed(updated.serverSeed, config),
    serverSeedHash: updated.serverSeedHash,
  } satisfies ConsumedSeed
}

export function rotateSeed(
  db: Db,
  config: AppConfig,
  userId: string,
  gameId: string,
) {
  return db.transaction(async (tx) => {
    await lockUserGameSeed(tx, userId, gameId)

    const activeBet = await tx.query.gameBet.findFirst({
      columns: { id: true },
      where: and(
        eq(schema.gameBet.userId, userId),
        eq(schema.gameBet.gameId, gameId),
        eq(schema.gameBet.status, 'active'),
      ),
    })
    if (activeBet) {
      throw conflict(
        'Finish or cash out the current game before rotating the seed',
      )
    }

    const [active] = await tx
      .select()
      .from(schema.fairnessSeed)
      .where(
        and(
          eq(schema.fairnessSeed.userId, userId),
          eq(schema.fairnessSeed.gameId, gameId),
          eq(schema.fairnessSeed.status, 'active'),
        ),
      )
      .for('update')

    if (!active) {
      throw notFound('No active seed found')
    }

    const [revealed] = await tx
      .update(schema.fairnessSeed)
      .set({ revealedAt: new Date(), status: 'revealed' })
      .where(eq(schema.fairnessSeed.id, active.id))
      .returning()
    const created = await createActiveSeed(tx, config, userId, gameId)

    if (!revealed) {
      throw new Error('Failed to reveal fairness seed')
    }

    return {
      active: {
        nextNonce: created.nonce,
        seedId: created.id,
        serverSeedHash: created.serverSeedHash,
      },
      revealed: {
        nonce: revealed.nonce,
        seedId: revealed.id,
        serverSeed: decryptSeed(revealed.serverSeed, config),
        serverSeedHash: revealed.serverSeedHash,
      },
    }
  })
}

export async function getSeedById(
  db: Pick<Db, 'query'>,
  seedId: string | null,
) {
  if (!seedId) {
    throw notFound('Seed not found')
  }
  const seed = await db.query.fairnessSeed.findFirst({
    where: eq(schema.fairnessSeed.id, seedId),
  })
  if (!seed) {
    throw notFound('Seed not found')
  }
  return seed
}
