import { generateRandomString, hashPassword } from 'better-auth/crypto'
import { sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { advisoryLock } from '@/lib/locks'

/** Every seed step runs inside the same transaction. */
type SeedDb = Parameters<Parameters<Db['transaction']>[0]>[0]

const DEFAULT_ADMIN_EMAIL = 'dev@example.com'
const DEFAULT_ADMIN_PASSWORD = 'Password@123'
const MIN_ADMIN_PASSWORD_LENGTH = 12
const KUCOIN_PAY_PROVIDER_ID = 'kucoinpay'
const KUCOIN_PAY_TRON_USDT_ROUTE_ID = 'kucoinpay-tron-usdt'
const ZEFFRA_PROVIDER_ID = 'zeffra'

const GAMES = [
  { name: 'Dice', slug: 'dice' },
  { name: 'Crash', slug: 'crash' },
  { name: 'Mines', slug: 'mines' },
  { name: 'Hilo', slug: 'hilo' },
  { name: 'Plinko', slug: 'plinko' },
  { name: 'Wheel', slug: 'wheel' },
]

export interface SeedOptions {
  adminEmail?: string
  adminPassword?: string
  nodeEnv: string
}

export interface AdminSeedCredentials {
  email: string
  password: string
}

export function adminSeedCredentials(
  options: SeedOptions,
): AdminSeedCredentials | null {
  const email = options.adminEmail?.trim()
  const password = options.adminPassword
  if (Boolean(email) !== Boolean(password)) {
    throw new Error(
      'SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be configured together',
    )
  }
  if (email && password) {
    if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
      throw new Error(
        `SEED_ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`,
      )
    }
    return { email, password }
  }
  if (options.nodeEnv === 'production') {
    return null
  }
  return {
    email: DEFAULT_ADMIN_EMAIL,
    password: DEFAULT_ADMIN_PASSWORD,
  }
}

async function seedCurrencies(db: SeedDb) {
  const currencies = [
    {
      bettingEnabled: true,
      code: 'USDT',
      decimals: 6,
      enabled: true,
      locale: 'en-US',
      symbol: 'USDT',
      type: 'crypto',
      walletEnabled: true,
    },
    {
      bettingEnabled: true,
      code: 'USD',
      decimals: 2,
      enabled: true,
      locale: 'en-US',
      symbol: 'USD',
      type: 'fiat',
      walletEnabled: true,
    },
  ]

  for (const currency of currencies) {
    await db
      .insert(schema.currency)
      .values(currency)
      .onConflictDoUpdate({
        set: {
          bettingEnabled: sql`excluded.betting_enabled`,
          decimals: sql`excluded.decimals`,
          enabled: sql`excluded.enabled`,
          locale: sql`excluded.locale`,
          symbol: sql`excluded.symbol`,
          type: sql`excluded.type`,
          walletEnabled: sql`excluded.wallet_enabled`,
        },
        target: schema.currency.code,
      })
  }
}

async function seedAdmin(db: SeedDb, credentials: AdminSeedCredentials) {
  const userId = generateRandomString(32, 'a-z', 'A-Z', '0-9')
  const password = await hashPassword(credentials.password)

  // Conflict-safe writes: an existing admin must not gain a second credential
  // account, and two concurrent seed runs must not both insert the user.
  const [created] = await db
    .insert(schema.user)
    .values({
      email: credentials.email,
      emailVerified: true,
      id: userId,
      name: 'Admin',
      role: 'admin',
    })
    .onConflictDoNothing({ target: schema.user.email })
    .returning({ id: schema.user.id })
  if (!created) {
    return
  }

  await db
    .insert(schema.account)
    .values({
      accountId: created.id,
      id: generateRandomString(32, 'a-z', 'A-Z', '0-9'),
      password,
      providerId: 'credential',
      userId: created.id,
    })
    .onConflictDoNothing()
}

async function seedHouse(db: SeedDb) {
  await db
    .insert(schema.user)
    .values({
      email: 'house@system.local',
      emailVerified: true,
      id: generateRandomString(32, 'a-z', 'A-Z', '0-9'),
      name: 'House',
      role: 'system',
    })
    .onConflictDoNothing({ target: schema.user.email })
}

async function seedGames(db: SeedDb) {
  for (const game of GAMES) {
    await db
      .insert(schema.game)
      .values({
        category: 'inhouse',
        id: generateRandomString(32, 'a-z', 'A-Z', '0-9'),
        launchType: 'internal',
        name: game.name,
        slug: game.slug,
      })
      .onConflictDoUpdate({
        set: { name: game.name },
        target: schema.game.slug,
      })
  }
}

async function seedPaymentProvider(db: SeedDb) {
  await db
    .insert(schema.paymentProvider)
    .values({
      code: 'zeffra',
      depositEnabled: true,
      enabled: true,
      id: ZEFFRA_PROVIDER_ID,
      name: 'Zeffra',
      withdrawalEnabled: true,
    })
    .onConflictDoUpdate({
      set: {
        depositEnabled: true,
        enabled: true,
        name: 'Zeffra',
        withdrawalEnabled: true,
      },
      target: schema.paymentProvider.code,
    })

  await db
    .insert(schema.paymentProvider)
    .values({
      code: 'kucoinpay',
      depositEnabled: true,
      enabled: true,
      id: KUCOIN_PAY_PROVIDER_ID,
      name: 'KuCoin Pay',
      withdrawalEnabled: true,
    })
    .onConflictDoUpdate({
      set: {
        code: 'kucoinpay',
        depositEnabled: true,
        enabled: true,
        name: 'KuCoin Pay',
        withdrawalEnabled: true,
      },
      target: schema.paymentProvider.code,
    })

  await db
    .insert(schema.cryptoRoute)
    .values({
      chain: 'TRON',
      code: KUCOIN_PAY_TRON_USDT_ROUTE_ID,
      currencyCode: 'USDT',
      depositEnabled: true,
      depositFeeRateBps: 20,
      enabled: true,
      id: KUCOIN_PAY_TRON_USDT_ROUTE_ID,
      minWithdrawAmount: 1_000_000n,
      payoutFeeFixed: 1_000_000n,
      priority: 0,
      providerId: KUCOIN_PAY_PROVIDER_ID,
      symbol: 'USDT',
      withdrawalEnabled: true,
    })
    .onConflictDoUpdate({
      set: {
        chain: 'TRON',
        currencyCode: 'USDT',
        depositEnabled: true,
        depositFeeRateBps: 20,
        enabled: true,
        minWithdrawAmount: 1_000_000n,
        payoutFeeFixed: 1_000_000n,
        providerId: KUCOIN_PAY_PROVIDER_ID,
        symbol: 'USDT',
        withdrawalEnabled: true,
      },
      target: schema.cryptoRoute.code,
    })

  const fiatRoutes = [
    {
      billingRequired: true,
      code: 'zeffra-apple-pay',
      country: 'US',
      depositEnabled: true,
      depositFeeFixed: 30n,
      depositFeeRateBps: 900,
      maxDepositAmount: 50_000n,
      maxWithdrawAmount: null,
      minDepositAmount: 100n,
      minWithdrawAmount: null,
      paymentMethod: 'apple_pay',
      payoutAccountType: null,
      payoutFeeFixed: 0n,
      payoutFeeRateBps: 0,
      priority: 0,
      providerPaymentCode: '111',
      reviewWithdrawAmount: null,
      withdrawalEnabled: false,
    },
    {
      billingRequired: true,
      code: 'zeffra-cash-app',
      country: 'US',
      depositEnabled: true,
      depositFeeFixed: 30n,
      depositFeeRateBps: 900,
      maxDepositAmount: 50_000n,
      maxWithdrawAmount: null,
      minDepositAmount: 100n,
      minWithdrawAmount: null,
      paymentMethod: 'cash_app',
      payoutAccountType: null,
      payoutFeeFixed: 0n,
      payoutFeeRateBps: 0,
      priority: 1,
      providerPaymentCode: '113',
      reviewWithdrawAmount: null,
      withdrawalEnabled: false,
    },
    {
      billingRequired: true,
      code: 'zeffra-google-pay',
      country: 'US',
      depositEnabled: true,
      depositFeeFixed: 30n,
      depositFeeRateBps: 900,
      maxDepositAmount: 50_000n,
      maxWithdrawAmount: null,
      minDepositAmount: 100n,
      minWithdrawAmount: null,
      paymentMethod: 'google_pay',
      payoutAccountType: null,
      payoutFeeFixed: 0n,
      payoutFeeRateBps: 0,
      priority: 2,
      providerPaymentCode: '114',
      reviewWithdrawAmount: null,
      withdrawalEnabled: false,
    },
    {
      billingRequired: false,
      code: 'zeffra-paypal',
      country: 'US',
      depositEnabled: false,
      depositFeeFixed: 0n,
      depositFeeRateBps: 0,
      maxDepositAmount: null,
      maxWithdrawAmount: 200_000n,
      minDepositAmount: null,
      minWithdrawAmount: 300n,
      paymentMethod: 'paypal',
      payoutAccountType: 'paypal',
      payoutFeeFixed: 30n,
      payoutFeeRateBps: 150,
      priority: 0,
      providerPaymentCode: '112',
      reviewWithdrawAmount: null,
      withdrawalEnabled: true,
    },
    {
      billingRequired: false,
      code: 'zeffra-debit-card',
      country: 'US',
      depositEnabled: false,
      depositFeeFixed: 0n,
      depositFeeRateBps: 0,
      maxDepositAmount: null,
      maxWithdrawAmount: 500_000n,
      minDepositAmount: null,
      minWithdrawAmount: 300n,
      paymentMethod: 'debit_card',
      payoutAccountType: 'card',
      payoutFeeFixed: 50n,
      payoutFeeRateBps: 200,
      priority: 1,
      providerPaymentCode: '117',
      reviewWithdrawAmount: null,
      withdrawalEnabled: true,
    },
  ] as const

  for (const route of fiatRoutes) {
    await db
      .insert(schema.fiatRoute)
      .values({
        ...route,
        currencyCode: 'USD',
        enabled: true,
        id: route.code,
        providerId: ZEFFRA_PROVIDER_ID,
      })
      .onConflictDoUpdate({
        set: {
          ...route,
          currencyCode: 'USD',
          enabled: true,
          providerId: ZEFFRA_PROVIDER_ID,
        },
        target: schema.fiatRoute.code,
      })
  }
}

/**
 * Seeds the platform defaults as one transaction.
 *
 * A failed or interrupted seed used to leave a half-populated platform (for
 * example, the admin user without its credential account). The transaction also
 * serialises concurrent seed runs so their conflict-safe upserts cannot
 * interleave into a partial state.
 */
const SEED_LOCK_KEY = 'seed:platform-defaults'

export async function seed(db: Db, options: SeedOptions) {
  const credentials = adminSeedCredentials(options)
  await db.transaction(async (tx) => {
    // Serialise concurrent seed runs. Every write below is conflict-safe, but
    // the lock keeps a second run from observing a half-committed snapshot.
    await advisoryLock(tx, SEED_LOCK_KEY)
    await seedCurrencies(tx)
    if (credentials) {
      await seedAdmin(tx, credentials)
    }
    await seedHouse(tx)
    await seedGames(tx)
    await seedPaymentProvider(tx)
  })
}
