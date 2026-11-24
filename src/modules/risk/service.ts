import { randomUUID } from 'node:crypto'

import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
} from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import {
  badRequest,
  conflict,
  failedDependency,
  notFound,
} from '@/lib/domain-errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { formatAmount, parseAmount } from '@/lib/money'

import { stricterLimit } from './limit-utils'
import type { CreateExclusionInput, UpdateLimitsInput } from './schema'
import { riskRejected } from './util'
import type { RiskLimitKey } from './util'

const USER_LIMIT_SOURCE = 'user'
const ADMIN_LIMIT_SOURCE = 'admin'

type UserRiskLimitRow = typeof schema.userRiskLimit.$inferSelect
type ExclusionType = CreateExclusionInput['type']

function exclusionType(value: string): ExclusionType {
  if (value === 'self_exclusion' || value === 'cooling_off') {
    return value
  }
  throw badRequest(`Unsupported exclusion type: ${value}`)
}

function limitResponse(
  currency: string,
  rows: UserRiskLimitRow[],
  decimals: number,
) {
  function format(value: bigint | null) {
    return value === null ? null : formatAmount(value, decimals)
  }
  let updatedAt = rows[0]?.updatedAt ?? new Date(0)
  for (const row of rows) {
    if (row.updatedAt > updatedAt) {
      updatedAt = row.updatedAt
    }
  }

  return {
    currency,
    limits: {
      dailyBetCap: format(stricterLimit(rows, 'dailyBetCap')),
      dailyDepositCap: format(stricterLimit(rows, 'dailyDepositCap')),
      dailyLossCap: format(stricterLimit(rows, 'dailyLossCap')),
      dailyWithdrawCap: format(stricterLimit(rows, 'dailyWithdrawCap')),
      singleBetCap: format(stricterLimit(rows, 'singleBetCap')),
      weeklyBetCap: format(stricterLimit(rows, 'weeklyBetCap')),
      weeklyLossCap: format(stricterLimit(rows, 'weeklyLossCap')),
    },
    updatedAt: updatedAt.toISOString(),
  }
}

export function createExclusion(
  db: Db,
  userId: string,
  input: CreateExclusionInput,
) {
  const now = new Date()
  let expiresAt: Date | null = null
  if (input.type === 'self_exclusion') {
    if (input.durationDays) {
      expiresAt = new Date(now.getTime() + input.durationDays * 86_400_000)
    }
  } else {
    expiresAt = new Date(now.getTime() + input.durationHours * 3_600_000)
  }

  return db.transaction(async (tx) => {
    // Bet admission takes the same lock before reading exclusions, so creating
    // an exclusion cannot race a bet that already passed the read.
    await advisoryLock(tx, LOCK_KEYS.exclusions(userId))
    await tx
      .update(schema.userExclusion)
      .set({ active: false })
      .where(
        and(
          eq(schema.userExclusion.userId, userId),
          eq(schema.userExclusion.type, input.type),
          eq(schema.userExclusion.active, true),
          isNotNull(schema.userExclusion.expiresAt),
          lte(schema.userExclusion.expiresAt, now),
        ),
      )

    const existing = await tx.query.userExclusion.findFirst({
      where: and(
        eq(schema.userExclusion.userId, userId),
        eq(schema.userExclusion.type, input.type),
        eq(schema.userExclusion.active, true),
        or(
          isNull(schema.userExclusion.expiresAt),
          gt(schema.userExclusion.expiresAt, now),
        ),
      ),
    })
    if (existing) {
      throw conflict(`An active ${input.type} already exists`)
    }

    const [created] = await tx
      .insert(schema.userExclusion)
      .values({
        active: true,
        expiresAt,
        id: randomUUID(),
        startsAt: now,
        type: input.type,
        userId,
      })
      .returning()
    if (!created) {
      throw new Error('Failed to create exclusion')
    }

    return {
      expiresAt: created.expiresAt?.toISOString() ?? null,
      id: created.id,
      startsAt: created.startsAt.toISOString(),
      type: exclusionType(created.type),
    }
  })
}

export async function listExclusions(db: Db, userId: string) {
  const now = new Date()
  const rows = await db.query.userExclusion.findMany({
    orderBy: [asc(schema.userExclusion.createdAt)],
    where: and(
      eq(schema.userExclusion.userId, userId),
      eq(schema.userExclusion.active, true),
      lte(schema.userExclusion.startsAt, now),
      or(
        isNull(schema.userExclusion.expiresAt),
        gt(schema.userExclusion.expiresAt, now),
      ),
    ),
  })

  return {
    items: rows.map((row) => ({
      expiresAt: row.expiresAt?.toISOString() ?? null,
      id: row.id,
      startsAt: row.startsAt.toISOString(),
      type: exclusionType(row.type),
    })),
  }
}

/**
 * Self-exclusion is a responsible-gambling control: letting the player lift it
 * the moment they regret it defeats the purpose. A cooling-off period may be
 * lifted by its own user, but the self-exclusion cooldown must run out first.
 */
const SELF_EXCLUSION_COOLDOWN_MS = 24 * 60 * 60 * 1000

export async function liftExclusion(
  db: Db,
  userId: string,
  exclusionId: string,
) {
  const row = await db.query.userExclusion.findFirst({
    where: and(
      eq(schema.userExclusion.id, exclusionId),
      eq(schema.userExclusion.userId, userId),
      eq(schema.userExclusion.active, true),
    ),
  })
  if (!row) {
    throw notFound('Active exclusion not found')
  }
  if (row.type === 'self_exclusion') {
    const liftableAt = row.startsAt.getTime() + SELF_EXCLUSION_COOLDOWN_MS
    if (Date.now() < liftableAt) {
      throw conflict(
        'A self-exclusion cannot be lifted during its cooling-down period',
      )
    }
    // An indefinite self-exclusion has no natural expiry; the cooldown above is
    // the only way out, so an expiry must be recorded when lifting it.
    if (!row.expiresAt) {
      throw conflict(
        'This self-exclusion is permanent; contact support to lift it',
      )
    }
  }
  const lifted = await db.transaction(async (tx) => {
    await advisoryLock(tx, LOCK_KEYS.exclusions(userId))
    const [updated] = await tx
      .update(schema.userExclusion)
      .set({ active: false, liftedAt: new Date() })
      .where(
        and(
          eq(schema.userExclusion.id, exclusionId),
          eq(schema.userExclusion.userId, userId),
          eq(schema.userExclusion.active, true),
        ),
      )
      .returning({ id: schema.userExclusion.id })
    return updated
  })
  if (!lifted) {
    throw notFound('Active exclusion not found')
  }
  return lifted
}

export async function listLimits(db: Db, userId: string) {
  const rows = await db.query.userRiskLimit.findMany({
    orderBy: [asc(schema.userRiskLimit.currency)],
    where: eq(schema.userRiskLimit.userId, userId),
  })
  if (rows.length === 0) {
    return { items: [] }
  }

  const currencies = await db
    .select()
    .from(schema.currency)
    .where(
      inArray(schema.currency.code, [
        ...new Set(rows.map((row) => row.currency)),
      ]),
    )
  const decimals = new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )
  const byCurrency = new Map<string, UserRiskLimitRow[]>()
  for (const row of rows) {
    const sourceRows = byCurrency.get(row.currency)
    if (sourceRows) {
      sourceRows.push(row)
    } else {
      byCurrency.set(row.currency, [row])
    }
  }

  return {
    items: [...byCurrency.entries()].map(([currency, sourceRows]) => {
      const scale = decimals.get(currency)
      if (scale === undefined) {
        throw failedDependency(`Currency missing for risk limits: ${currency}`)
      }
      return limitResponse(currency, sourceRows, scale)
    }),
  }
}

async function upsertLimits(
  db: Db,
  userId: string,
  input: UpdateLimitsInput,
  source: 'admin' | 'user',
) {
  const currency = await findCurrency(db, input.currency)
  if (!currency.enabled) {
    throw badRequest(`Currency is disabled: ${currency.code}`)
  }

  const existing = await db.query.userRiskLimit.findFirst({
    where: and(
      eq(schema.userRiskLimit.userId, userId),
      eq(schema.userRiskLimit.currency, currency.code),
      eq(schema.userRiskLimit.source, source),
    ),
  })
  function parseLimit(key: RiskLimitKey) {
    const value = input[key]
    if (value === undefined) {
      return existing?.[key] ?? null
    }
    if (value === null) {
      return null
    }
    const parsed = parseAmount(value, currency.decimals)
    if (parsed <= 0n) {
      throw badRequest(`${key} must be positive`)
    }
    return parsed
  }
  const next = {
    dailyBetCap: parseLimit('dailyBetCap'),
    dailyDepositCap: parseLimit('dailyDepositCap'),
    dailyLossCap: parseLimit('dailyLossCap'),
    dailyWithdrawCap: parseLimit('dailyWithdrawCap'),
    singleBetCap: parseLimit('singleBetCap'),
    weeklyBetCap: parseLimit('weeklyBetCap'),
    weeklyLossCap: parseLimit('weeklyLossCap'),
  }

  const [row] = await db
    .insert(schema.userRiskLimit)
    .values({
      ...next,
      currency: currency.code,
      source,
      userId,
    })
    .onConflictDoUpdate({
      set: { ...next, updatedAt: new Date() },
      target: [
        schema.userRiskLimit.userId,
        schema.userRiskLimit.currency,
        schema.userRiskLimit.source,
      ],
    })
    .returning()
  if (!row) {
    throw failedDependency('Failed to update risk limits')
  }

  const rows = await db.query.userRiskLimit.findMany({
    where: and(
      eq(schema.userRiskLimit.userId, userId),
      eq(schema.userRiskLimit.currency, currency.code),
    ),
  })
  return limitResponse(currency.code, rows, currency.decimals)
}

export function updateLimits(db: Db, userId: string, input: UpdateLimitsInput) {
  return upsertLimits(db, userId, input, USER_LIMIT_SOURCE)
}

export function updateAdminLimits(
  db: Db,
  userId: string,
  input: UpdateLimitsInput,
) {
  return upsertLimits(db, userId, input, ADMIN_LIMIT_SOURCE)
}

export async function assertWithdrawalAllowed(
  db: Pick<Db, 'query'>,
  userId: string,
) {
  const now = new Date()
  const exclusions = await db.query.userExclusion.findMany({
    where: and(
      eq(schema.userExclusion.userId, userId),
      eq(schema.userExclusion.active, true),
      lte(schema.userExclusion.startsAt, now),
      or(
        isNull(schema.userExclusion.expiresAt),
        gt(schema.userExclusion.expiresAt, now),
      ),
    ),
  })
  if (exclusions.some((exclusion) => exclusion.type === 'self_exclusion')) {
    throw riskRejected(
      'self_excluded',
      'Withdrawals are blocked by a self-exclusion',
    )
  }
  if (exclusions.some((exclusion) => exclusion.type === 'cooling_off')) {
    throw riskRejected(
      'cooling_off',
      'Withdrawals are blocked by a cooling-off period',
    )
  }
}

export {
  assertDepositWithinDailyLimitInTransaction,
  assertWithdrawalWithinDailyLimitInTransaction,
} from './daily'
export {
  assertBetAllowedInTransaction,
  recordBetPayoutInTransaction,
  recordBetRejected,
  recordBetRefundInTransaction,
  recordChargebackDebtInTransaction,
} from './betting'
export type { BetRiskContext } from './betting'
