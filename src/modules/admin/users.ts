import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { Auth } from '@/lib/auth'
import { currency as findCurrency } from '@/lib/currency'
import { domainError } from '@/lib/domain-errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { formatAmount } from '@/lib/money'
import type { UpdateLimitsInput } from '@/modules/risk/schema'
import {
  listExclusions,
  listLimits,
  updateAdminLimits,
} from '@/modules/risk/service'
import { getWageringSummary } from '@/modules/risk/wagering'
import type { WalletTransaction } from '@/modules/wallet/ledger'

function userRecord(user: typeof schema.user.$inferSelect) {
  return {
    accountType: user.accountType,
    banExpires: user.banExpires?.toISOString() ?? null,
    banReason: user.banReason,
    banned: user.banned ?? false,
    createdAt: user.createdAt.toISOString(),
    currency: user.currency,
    email: user.email,
    emailVerified: user.emailVerified,
    fundMode: user.fundMode,
    id: user.id,
    image: user.image,
    name: user.name,
    operatorExpiresAt: user.operatorExpiresAt?.toISOString() ?? null,
    operatorNote: user.operatorNote,
    operatorOwner: user.operatorOwner,
    role: user.role,
    uid: user.uid,
    updatedAt: user.updatedAt.toISOString(),
  }
}

async function requireUser(db: Db, userId: string) {
  const user = await db.query.user.findFirst({
    where: eq(schema.user.id, userId),
  })
  if (!user) {
    throw domainError(404, 'User not found')
  }
  return user
}

async function assertRoleChangeAllowed(
  tx: WalletTransaction,
  userId: string,
  actorUserId: string,
  role: 'admin' | 'user',
) {
  if (userId === actorUserId) {
    throw domainError(400, 'You cannot change your own role', {
      code: 'self_role_change',
    })
  }

  await advisoryLock(tx, LOCK_KEYS.adminRoles)
  const user = await tx.query.user.findFirst({
    where: eq(schema.user.id, userId),
  })
  if (!user) {
    throw domainError(404, 'User not found')
  }

  if (user.role === 'admin' && role !== 'admin') {
    const [counted] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.user)
      .where(eq(schema.user.role, 'admin'))
    if ((counted?.total ?? 0) <= 1) {
      throw domainError(400, 'Cannot demote the last admin', {
        code: 'last_admin',
      })
    }
  }
  return user
}

async function currencyDecimals(db: Db, codes: string[]) {
  const unique = [...new Set(codes)]
  if (unique.length === 0) {
    return new Map<string, number>()
  }
  const rows = await db.query.currency.findMany({
    columns: { code: true, decimals: true },
    where: inArray(schema.currency.code, unique),
  })
  return new Map(rows.map((row) => [row.code, row.decimals]))
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

export async function listAdminUsers(
  db: Db,
  query: {
    accountType?: string
    banned?: boolean
    expired?: boolean
    fundMode?: string
    page: number
    pageSize: number
    role?: string
    search?: string
  },
) {
  const filters: SQL[] = []
  if (query.accountType) {
    filters.push(eq(schema.user.accountType, query.accountType))
  }
  if (query.banned !== undefined) {
    filters.push(eq(schema.user.banned, query.banned))
  }
  if (query.expired !== undefined) {
    const now = new Date()
    if (query.expired) {
      filters.push(lte(schema.user.operatorExpiresAt, now))
    } else {
      const active = or(
        isNull(schema.user.operatorExpiresAt),
        gt(schema.user.operatorExpiresAt, now),
      )
      if (active) {
        filters.push(active)
      }
    }
  }
  if (query.fundMode) {
    filters.push(eq(schema.user.fundMode, query.fundMode))
  }
  if (query.role) {
    filters.push(eq(schema.user.role, query.role))
  }
  if (query.search) {
    const pattern = `%${query.search}%`
    const search = or(
      ilike(schema.user.email, pattern),
      ilike(schema.user.name, pattern),
      ilike(schema.user.operatorOwner, pattern),
      ilike(sql`${schema.user.uid}::text`, pattern),
    )
    if (search) {
      filters.push(search)
    }
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const offset = (query.page - 1) * query.pageSize
  const [users, [counted]] = await Promise.all([
    db.query.user.findMany({
      limit: query.pageSize,
      offset,
      orderBy: [desc(schema.user.createdAt)],
      where,
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.user)
      .where(where ?? sql`true`),
  ])
  return {
    items: users.map(userRecord),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function getAdminUser(db: Db, userId: string) {
  return userRecord(await requireUser(db, userId))
}

export async function createAdminOperatorUser(
  db: Db,
  auth: Auth,
  headers: Headers,
  input: {
    accountType: 'demo' | 'test'
    email: string
    expiresAt?: string
    name: string
    note: string
    owner: string
    password: string
  },
) {
  const created = await auth.api.createUser({
    body: {
      email: input.email.trim().toLowerCase(),
      name: input.name,
      password: input.password,
      role: 'user',
    },
    headers,
  })
  const [user] = await db
    .update(schema.user)
    .set({
      accountType: input.accountType,
      emailVerified: true,
      fundMode: 'virtual',
      operatorExpiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      operatorNote: input.note,
      operatorOwner: input.owner,
    })
    .where(eq(schema.user.id, created.user.id))
    .returning()
  if (!user) {
    throw domainError(500, 'Failed to configure operator account')
  }
  return userRecord(user)
}

export function updateAdminUser(
  db: Db,
  userId: string,
  actorUserId: string,
  input: {
    operator?: {
      expiresAt?: string | null
      note?: string | null
      owner?: string
    }
    role?: 'admin' | 'user'
  },
) {
  return db.transaction(async (tx) => {
    let user = await tx.query.user.findFirst({
      where: eq(schema.user.id, userId),
    })
    if (!user) {
      throw domainError(404, 'User not found')
    }

    if (input.role !== undefined && input.role !== user.role) {
      user = await assertRoleChangeAllowed(tx, userId, actorUserId, input.role)
    }

    if (input.operator !== undefined && user.fundMode !== 'virtual') {
      throw domainError(
        400,
        'Operator profile fields require a virtual account',
      )
    }

    const [updated] = await tx
      .update(schema.user)
      .set({
        ...(input.role === undefined ? {} : { role: input.role }),
        ...(input.operator?.expiresAt === undefined
          ? {}
          : {
              operatorExpiresAt:
                input.operator.expiresAt === null
                  ? null
                  : new Date(input.operator.expiresAt),
            }),
        ...(input.operator?.note === undefined
          ? {}
          : { operatorNote: input.operator.note }),
        ...(input.operator?.owner === undefined
          ? {}
          : { operatorOwner: input.operator.owner }),
      })
      .where(eq(schema.user.id, userId))
      .returning()
    if (!updated) {
      throw domainError(404, 'User not found')
    }
    return userRecord(updated)
  })
}

export async function listAdminUserWallets(db: Db, userId: string) {
  await requireUser(db, userId)
  const wallets = await db.query.wallet.findMany({
    orderBy: [asc(schema.wallet.currency)],
    where: eq(schema.wallet.userId, userId),
  })
  const decimals = await currencyDecimals(
    db,
    wallets.map((wallet) => wallet.currency),
  )
  return {
    items: wallets.map((wallet) => ({
      balance: formatAmount(wallet.balance, decimals.get(wallet.currency) ?? 0),
      createdAt: wallet.createdAt.toISOString(),
      currency: wallet.currency,
      decimals: decimals.get(wallet.currency) ?? 0,
      id: wallet.id,
      lockedBalance: formatAmount(
        wallet.lockedBalance,
        decimals.get(wallet.currency) ?? 0,
      ),
      updatedAt: wallet.updatedAt.toISOString(),
      userId: wallet.userId,
    })),
  }
}

export async function listAdminUserBets(
  db: Db,
  userId: string,
  query: { page: number; pageSize: number },
) {
  await requireUser(db, userId)
  const offset = (query.page - 1) * query.pageSize
  const [rows, [counted]] = await Promise.all([
    db.query.gameBet.findMany({
      limit: query.pageSize,
      offset,
      orderBy: [desc(schema.gameBet.createdAt)],
      where: eq(schema.gameBet.userId, userId),
      with: { game: { columns: { slug: true } } },
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.gameBet)
      .where(eq(schema.gameBet.userId, userId)),
  ])
  const decimals = await currencyDecimals(
    db,
    rows.map((row) => row.currency),
  )
  return {
    items: rows.map((row) => ({
      amount: formatAmount(row.amount, decimals.get(row.currency) ?? 0),
      createdAt: row.createdAt.toISOString(),
      currency: row.currency,
      game: row.game.slug,
      id: row.id,
      payout: formatAmount(row.payout, decimals.get(row.currency) ?? 0),
      result: objectRecord(row.result),
      status: row.status,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function listAdminUserRiskEvents(db: Db, userId: string) {
  await requireUser(db, userId)
  const rows = await db.query.riskEvent.findMany({
    orderBy: [desc(schema.riskEvent.createdAt)],
    where: eq(schema.riskEvent.userId, userId),
  })
  return {
    items: rows.map((row) => ({
      createdAt: row.createdAt.toISOString(),
      details: row.details,
      detector: row.detector,
      id: row.id,
      referenceId: row.referenceId,
      referenceType: row.referenceType,
      resolutionReason: row.resolutionReason,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      resolvedBy: row.resolvedBy,
      severity: row.severity,
      status: row.status,
      type: row.type,
      userId: row.userId,
    })),
  }
}

export async function listAdminUserExclusions(db: Db, userId: string) {
  await requireUser(db, userId)
  return listExclusions(db, userId)
}

export async function getAdminUserWagering(
  db: Db,
  userId: string,
  requestedCurrency?: string,
) {
  await requireUser(db, userId)
  const active = await findCurrency(db, requestedCurrency)
  return getWageringSummary(db, userId, active.code, {
    ratio: 0,
    reportingCurrency: active.code,
  })
}

export async function getAdminUserLimits(db: Db, userId: string) {
  await requireUser(db, userId)
  return listLimits(db, userId)
}

export async function updateAdminUserLimits(
  db: Db,
  userId: string,
  input: UpdateLimitsInput,
) {
  await requireUser(db, userId)
  return updateAdminLimits(db, userId, input)
}
