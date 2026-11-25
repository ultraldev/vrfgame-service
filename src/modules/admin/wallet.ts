import { randomUUID } from 'node:crypto'

import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { currency as findCurrency } from '@/lib/currency'
import { badRequest, notFound } from '@/lib/domain-errors'
import { formatAmount, parseAmount } from '@/lib/money'
import { resourceFailures } from '@/lib/schemas'
import {
  creditInTransaction,
  debitInTransaction,
} from '@/modules/wallet/ledger'
import { ensureWallet, publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'
import type { WalletReferenceType } from '@/modules/wallet/util'

import { AdminPageQuery, DecimalAmount, pageOffset } from './common'

const PREFIX = `${API_PREFIX}/admin/wallet`
const failures = resourceFailures

export const AdminWalletTransactionsQuery = AdminPageQuery.extend({
  currency: z.string().trim().min(1).max(16).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  type: z
    .enum(['chargeback', 'credit', 'debit', 'lock', 'settle', 'unlock'])
    .optional(),
  userId: z.string().trim().min(1).max(256).optional(),
})

export const AdminUserWalletTransactionsQuery =
  AdminWalletTransactionsQuery.omit({
    currency: true,
    userId: true,
  })

export const AdminWalletTransaction = z.object({
  amount: z.string(),
  balanceAfter: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  id: z.string(),
  idempotencyKey: z.string().nullable(),
  referenceId: z.string(),
  referenceType: z.string(),
  type: z.string(),
  userId: z.string(),
  walletId: z.string(),
})

export const AdminWalletTransactionList = z.object({
  items: z.array(AdminWalletTransaction),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

z.globalRegistry.add(AdminWalletTransaction, {
  id: 'AdminWalletTransaction',
})
z.globalRegistry.add(AdminWalletTransactionList, {
  id: 'AdminWalletTransactionList',
})

async function listTransactions(
  db: Db,
  query: z.infer<typeof AdminWalletTransactionsQuery>,
) {
  const filters: SQL[] = []
  if (query.currency) {
    filters.push(eq(schema.wallet.currency, query.currency.toUpperCase()))
  }
  if (query.from) {
    filters.push(gte(schema.walletTransaction.createdAt, new Date(query.from)))
  }
  if (query.to) {
    filters.push(lt(schema.walletTransaction.createdAt, new Date(query.to)))
  }
  if (query.type) {
    filters.push(eq(schema.walletTransaction.type, query.type))
  }
  if (query.userId) {
    filters.push(eq(schema.wallet.userId, query.userId))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        amount: schema.walletTransaction.amount,
        balanceAfter: schema.walletTransaction.balanceAfter,
        createdAt: schema.walletTransaction.createdAt,
        currency: schema.wallet.currency,
        decimals: schema.currency.decimals,
        id: schema.walletTransaction.id,
        idempotencyKey: schema.walletTransaction.idempotencyKey,
        referenceId: schema.walletTransaction.referenceId,
        referenceType: schema.walletTransaction.referenceType,
        type: schema.walletTransaction.type,
        userId: schema.wallet.userId,
        walletId: schema.walletTransaction.walletId,
      })
      .from(schema.walletTransaction)
      .innerJoin(
        schema.wallet,
        eq(schema.wallet.id, schema.walletTransaction.walletId),
      )
      .innerJoin(
        schema.currency,
        eq(schema.currency.code, schema.wallet.currency),
      )
      .where(where)
      .orderBy(
        desc(schema.walletTransaction.createdAt),
        desc(schema.walletTransaction.id),
      )
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.walletTransaction)
      .innerJoin(
        schema.wallet,
        eq(schema.wallet.id, schema.walletTransaction.walletId),
      )
      .where(where),
  ])
  return {
    items: rows.map((row) => ({
      amount: formatAmount(row.amount, row.decimals),
      balanceAfter: formatAmount(row.balanceAfter, row.decimals),
      createdAt: row.createdAt.toISOString(),
      currency: row.currency,
      decimals: row.decimals,
      id: row.id,
      idempotencyKey: row.idempotencyKey,
      referenceId: row.referenceId,
      referenceType: row.referenceType,
      type: row.type,
      userId: row.userId,
      walletId: row.walletId,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export const AdminWalletTransactionInput = z.object({
  amount: DecimalAmount,
  costType: z.enum(['none', 'expense']).default('none'),
  direction: z.enum(['credit', 'debit']),
  reason: z.string().trim().min(1).max(500).optional(),
})

export const AdminWalletTransactionParams = z.object({
  currency: z.string().trim().min(1).max(16),
  userId: z.string().trim().min(1).max(256),
})

export const AdminWalletTransactionHeaders = z.object({
  'idempotency-key': z.string().trim().min(8).max(128),
})

export const AdminWalletTransactionResult = z.object({
  balanceAfter: z.string(),
  costType: z.enum(['none', 'expense']),
  currency: z.string(),
  direction: z.enum(['credit', 'debit']),
  replayed: z.boolean(),
  transactionId: z.string(),
})

z.globalRegistry.add(AdminWalletTransactionResult, {
  id: 'AdminWalletTransactionResult',
})

export function walletTransactionSemantics(
  input: z.infer<typeof AdminWalletTransactionInput>,
  fundMode: string,
) {
  const reason = input.reason?.trim()
  if (input.costType === 'expense' && input.direction === 'debit') {
    throw badRequest('Expense funding must be a credit')
  }
  if (input.costType === 'expense' && fundMode === 'virtual') {
    throw badRequest(
      'Virtual accounts can only be funded without recording a platform expense',
    )
  }
  if (
    (input.costType === 'expense' ||
      input.direction === 'debit' ||
      fundMode === 'virtual') &&
    !reason
  ) {
    throw badRequest('A reason is required for this operation')
  }

  let referenceType: WalletReferenceType = WALLET_REFERENCES.deposit
  if (input.costType === 'expense') {
    referenceType = WALLET_REFERENCES.expense
  } else if (input.direction === 'debit' || fundMode === 'virtual') {
    referenceType = WALLET_REFERENCES.adminAdjust
  }
  return { reason, referenceType }
}

async function createAdminWalletTransaction(
  db: Db,
  redis: FastifyInstance['redis'],
  userId: string,
  currency: string,
  actorUserId: string,
  idempotencyKey: string,
  input: z.infer<typeof AdminWalletTransactionInput>,
) {
  const active = await findCurrency(db, currency)
  const amount = parseAmount(input.amount, active.decimals)
  if (amount <= 0n) {
    throw badRequest('Transaction amount must be positive')
  }
  const user = await db.query.user.findFirst({
    columns: { fundMode: true, id: true },
    where: eq(schema.user.id, userId),
  })
  if (!user) {
    throw notFound('User not found')
  }
  const { reason, referenceType } = walletTransactionSemantics(
    input,
    user.fundMode,
  )

  const wallet = await ensureWallet(db, userId, active.code)
  const operationKey = `admin-fund:${actorUserId}:${idempotencyKey}`
  const mutation = await db.transaction(async (tx) => {
    const result =
      input.direction === 'credit'
        ? await creditInTransaction(tx, {
            amount,
            idempotencyKey: operationKey,
            reference: {
              referenceId: operationKey,
              referenceType,
            },
            walletId: wallet.id,
          })
        : await debitInTransaction(tx, {
            amount,
            idempotencyKey: operationKey,
            reference: {
              referenceId: operationKey,
              referenceType,
            },
            walletId: wallet.id,
          })
    if (!result.replayed) {
      await tx.insert(schema.riskEvent).values({
        dedupeKey: operationKey,
        details: {
          actorUserId,
          amount: input.amount,
          amountMinor: amount.toString(),
          costType: input.costType,
          direction: input.direction,
          idempotencyKey,
          reason,
        },
        detector: 'admin_adjustment',
        id: randomUUID(),
        referenceId: operationKey,
        referenceType,
        severity: 'info',
        status: 'actioned',
        type: 'admin_adjustment',
        userId,
      })
    }
    return result
  })
  if (!mutation.replayed) {
    await publishWalletBalance(redis, db, userId, active.code)
  }
  return {
    balanceAfter: formatAmount(mutation.balanceAfter, active.decimals),
    costType: input.costType,
    currency: active.code,
    direction: input.direction,
    replayed: mutation.replayed,
    transactionId: mutation.transactionId,
  }
}

export function registerAdminWalletRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: (request) => listTransactions(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetWalletTransactions',
      querystring: AdminWalletTransactionsQuery,
      response: { 200: AdminWalletTransactionList, ...failures },
    },
    url: `${PREFIX}/transactions`,
  })

  app.route({
    handler: (request) =>
      listTransactions(fastify.db, {
        ...request.query,
        currency: request.params.currency,
        userId: request.params.userId,
      }),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetUserWalletTransactions',
      params: AdminWalletTransactionParams,
      querystring: AdminUserWalletTransactionsQuery,
      response: { 200: AdminWalletTransactionList, ...failures },
    },
    url: `${API_PREFIX}/admin/users/:userId/wallets/:currency/transactions`,
  })

  app.route({
    handler: (request) => {
      const { user } = fastify.auth.session(request)
      return createAdminWalletTransaction(
        fastify.db,
        fastify.redis,
        request.params.userId,
        request.params.currency,
        user.id,
        request.headers['idempotency-key'],
        request.body,
      )
    },
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminWalletTransactionInput,
      headers: AdminWalletTransactionHeaders,
      operationId: 'adminCreateWalletTransaction',
      params: AdminWalletTransactionParams,
      response: { 200: AdminWalletTransactionResult, ...failures },
    },
    url: `${API_PREFIX}/admin/users/:userId/wallets/:currency/transactions`,
  })
}
