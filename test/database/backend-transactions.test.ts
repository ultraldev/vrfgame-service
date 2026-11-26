import { randomUUID } from 'node:crypto'
import path from 'node:path'

import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { loadConfig } from '@/lib/config'
import { updateAdminUser } from '@/modules/admin/users'
import { openCrateBatch } from '@/modules/case/service'
import { skipHiloCard, startHiloBet } from '@/modules/game/hilo/service'
import { recordBetRefundInTransaction } from '@/modules/risk/service'
import { dayBucket, weekBucket } from '@/modules/risk/util'

const databaseUrl = process.env.TEST_DATABASE_URL

interface Fixture {
  crateId: string
  crateSlug: string
  userId: string
}

const fixtures: Fixture[] = []
let pool: Pool | undefined
let db: Db | undefined

function requireDb() {
  if (!db) {
    throw new Error('TEST_DATABASE_URL is required')
  }
  return db
}

async function createFixture(
  balance: bigint,
  payout = '100',
): Promise<Fixture> {
  const database = requireDb()
  const userId = randomUUID()
  const crateId = randomUUID()
  const revisionId = randomUUID()
  const crateSlug = `test-case-${randomUUID()}`

  await database
    .insert(schema.currency)
    .values({
      bettingEnabled: true,
      code: 'USD',
      decimals: 2,
      enabled: true,
      locale: 'en-US',
      symbol: 'USD',
      type: 'fiat',
      walletEnabled: true,
    })
    .onConflictDoUpdate({
      set: { bettingEnabled: true, enabled: true, walletEnabled: true },
      target: schema.currency.code,
    })
  await database.insert(schema.user).values({
    email: `${userId}@test.local`,
    emailVerified: true,
    id: userId,
    name: 'Database Test User',
    role: 'user',
  })
  await database.insert(schema.wallet).values({
    balance,
    currency: 'USD',
    id: randomUUID(),
    lockedBalance: 0n,
    userId,
  })
  await database.insert(schema.crate).values({
    baseCurrency: 'USD',
    coverUrl: null,
    id: crateId,
    name: 'Database Test Crate',
    slug: crateSlug,
    sortOrder: 0,
    status: 'published',
  })
  await database.insert(schema.crateRevision).values({
    crateId,
    id: revisionId,
    items: [
      {
        id: randomUUID(),
        imageUrl: null,
        name: 'Test Drop',
        payout,
        rarity: 'common',
        slug: `drop-${randomUUID()}`,
        sortOrder: 0,
        weight: 1,
      },
    ],
    rtpBps: 8500,
    version: 1,
  })
  await database
    .update(schema.crate)
    .set({ currentRevisionId: revisionId })
    .where(eq(schema.crate.id, crateId))
  await database.insert(schema.cratePrice).values({
    crateId,
    currency: 'USD',
    price: 100n,
  })

  const fixture = { crateId, crateSlug, userId }
  fixtures.push(fixture)
  return fixture
}

async function cleanupFixture(fixture: Fixture) {
  const database = requireDb()
  await database.delete(schema.user).where(eq(schema.user.id, fixture.userId))
  await database
    .delete(schema.crate)
    .where(eq(schema.crate.id, fixture.crateId))
}

function testConfig() {
  return loadConfig({
    BETTER_AUTH_SECRET: 'database-test-secret',
    BETTER_AUTH_URL: 'http://localhost:8000',
    DATABASE_URL: databaseUrl ?? '',
    REDIS_URL: 'redis://localhost:6379',
    TRUSTED_ORIGINS: 'http://localhost:3000',
  })
}

describe.runIf(Boolean(databaseUrl))('backend transaction behavior', () => {
  beforeAll(async () => {
    if (!databaseUrl) {
      return
    }
    pool = new Pool({ connectionString: databaseUrl })
    db = drizzle(pool, { schema })
    await migrate(db, {
      migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
    })
  }, 30_000)

  afterEach(async () => {
    for (const fixture of fixtures.splice(0)) {
      await cleanupFixture(fixture)
    }
  })

  afterAll(async () => {
    await pool?.end()
  })

  it('stores and pays crate payouts in minor units', async () => {
    const database = requireDb()
    const fixture = await createFixture(100n)
    try {
      const result = await openCrateBatch(
        database,
        testConfig(),
        fixture.userId,
        {
          clientSeed: 'client',
          count: 1,
          crateSlug: fixture.crateSlug,
          idempotencyKey: `case-unit-${randomUUID()}`,
        },
      )

      expect(result.opens).toHaveLength(1)
      expect(result.opens[0]).toMatchObject({
        amount: '1.00',
        payout: '1.00',
      })
      const [wallet] = await database
        .select()
        .from(schema.wallet)
        .where(
          and(
            eq(schema.wallet.userId, fixture.userId),
            eq(schema.wallet.currency, 'USD'),
          ),
        )
      expect(wallet?.balance).toBe(100n)
    } finally {
      await cleanupFixture(fixture)
    }
  })

  it('rolls back every opening when a later item cannot be funded', async () => {
    const database = requireDb()
    const fixture = await createFixture(100n, '0')
    try {
      await expect(
        openCrateBatch(database, testConfig(), fixture.userId, {
          clientSeed: 'client',
          count: 2,
          crateSlug: fixture.crateSlug,
          idempotencyKey: `case-batch-${randomUUID()}`,
        }),
      ).rejects.toThrow('Insufficient balance')

      const openings = await database.query.caseOpen.findMany({
        where: eq(schema.caseOpen.userId, fixture.userId),
      })
      const counters = await database.query.userBetCounter.findMany({
        where: eq(schema.userBetCounter.userId, fixture.userId),
      })
      const [wallet] = await database
        .select()
        .from(schema.wallet)
        .where(
          and(
            eq(schema.wallet.userId, fixture.userId),
            eq(schema.wallet.currency, 'USD'),
          ),
        )

      expect(openings).toHaveLength(0)
      expect(counters).toHaveLength(0)
      expect(wallet?.balance).toBe(100n)
      expect(wallet?.lockedBalance).toBe(0n)
    } finally {
      await cleanupFixture(fixture)
    }
  })

  it('does not advance hilo state when a skipped action is retried', async () => {
    const database = requireDb()
    const userId = randomUUID()
    const gameId = randomUUID()
    const gameSlug = 'hilo'
    try {
      await database
        .insert(schema.currency)
        .values({
          bettingEnabled: true,
          code: 'USD',
          decimals: 2,
          enabled: true,
          locale: 'en-US',
          symbol: 'USD',
          type: 'fiat',
          walletEnabled: true,
        })
        .onConflictDoUpdate({
          set: { bettingEnabled: true, enabled: true, walletEnabled: true },
          target: schema.currency.code,
        })
      await database
        .insert(schema.game)
        .values({
          category: 'inhouse',
          id: gameId,
          launchType: 'internal',
          name: 'Hilo',
          slug: gameSlug,
        })
        .onConflictDoUpdate({
          set: { name: 'Hilo', status: 'active' },
          target: schema.game.slug,
        })
      const [game] = await database
        .select({ id: schema.game.id })
        .from(schema.game)
        .where(eq(schema.game.slug, gameSlug))
      if (!game) {
        throw new Error('Hilo game fixture was not created')
      }
      await database.insert(schema.user).values({
        email: `${userId}@test.local`,
        emailVerified: true,
        id: userId,
        name: 'Hilo Test User',
        role: 'user',
      })
      await database.insert(schema.wallet).values({
        balance: 1000n,
        currency: 'USD',
        id: randomUUID(),
        lockedBalance: 0n,
        userId,
      })

      const config = testConfig()
      const bet = await startHiloBet(database, config, userId, {
        amount: '1.00',
        clientSeed: 'client',
        currency: 'USD',
        idempotencyKey: `hilo-start-${randomUUID()}`,
      })
      const actionKey = `hilo-skip-${randomUUID()}`
      const first = await skipHiloCard(
        database,
        config,
        userId,
        bet.betId,
        actionKey,
      )
      const replay = await skipHiloCard(
        database,
        config,
        userId,
        bet.betId,
        actionKey,
      )

      expect(replay.rounds).toStrictEqual(first.rounds)
      expect(replay.nextNonce).toBe(first.nextNonce)
    } finally {
      await database.delete(schema.user).where(eq(schema.user.id, userId))
    }
  })

  it('serializes concurrent last-admin demotions', async () => {
    const database = requireDb()
    const firstAdminId = randomUUID()
    const secondAdminId = randomUUID()
    try {
      await database.insert(schema.user).values([
        {
          email: `${firstAdminId}@test.local`,
          emailVerified: true,
          id: firstAdminId,
          name: 'First Admin',
          role: 'admin',
        },
        {
          email: `${secondAdminId}@test.local`,
          emailVerified: true,
          id: secondAdminId,
          name: 'Second Admin',
          role: 'admin',
        },
      ])

      const results = await Promise.allSettled([
        updateAdminUser(database, secondAdminId, firstAdminId, {
          role: 'user',
        }),
        updateAdminUser(database, firstAdminId, secondAdminId, {
          role: 'user',
        }),
      ])

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1)
      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1)
      const admins = await database.query.user.findMany({
        where: eq(schema.user.role, 'admin'),
      })
      const fixtureAdmins = new Set<string>([firstAdminId, secondAdminId])
      expect(
        admins.filter((admin) => fixtureAdmins.has(admin.id)),
      ).toHaveLength(1)
    } finally {
      await database.delete(schema.user).where(eq(schema.user.id, firstAdminId))
      await database
        .delete(schema.user)
        .where(eq(schema.user.id, secondAdminId))
    }
  })

  it('reverses wagering in the original risk buckets on refund', async () => {
    const database = requireDb()
    const userId = randomUUID()
    const occurredAt = new Date('2026-05-04T23:59:00.000Z')
    const day = dayBucket(occurredAt)
    const week = weekBucket(occurredAt)
    try {
      await database
        .insert(schema.currency)
        .values({
          bettingEnabled: true,
          code: 'USD',
          decimals: 2,
          enabled: true,
          locale: 'en-US',
          symbol: 'USD',
          type: 'fiat',
          walletEnabled: true,
        })
        .onConflictDoUpdate({
          set: { bettingEnabled: true, enabled: true, walletEnabled: true },
          target: schema.currency.code,
        })
      await database.insert(schema.user).values({
        email: `${userId}@test.local`,
        emailVerified: true,
        id: userId,
        name: 'Refund Test User',
        role: 'user',
      })
      await database.insert(schema.userBetCounter).values([
        {
          bucket: day,
          currency: 'USD',
          payout: 0n,
          userId,
          wagered: 100n,
          window: 'day',
        },
        {
          bucket: week,
          currency: 'USD',
          payout: 0n,
          userId,
          wagered: 100n,
          window: 'week',
        },
      ])

      await database.transaction((tx) =>
        recordBetRefundInTransaction(
          tx,
          {
            amount: 60n,
            currency: 'USD',
            game: 'crash',
            idempotencyKey: `refund-${randomUUID()}`,
            userId,
          },
          occurredAt,
        ),
      )

      const counters = await database.query.userBetCounter.findMany({
        where: eq(schema.userBetCounter.userId, userId),
      })
      expect(counters).toHaveLength(2)
      expect(counters.every((counter) => counter.wagered === 40n)).toBeTruthy()
    } finally {
      await database.delete(schema.user).where(eq(schema.user.id, userId))
    }
  })
})
