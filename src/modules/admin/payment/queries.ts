import { and, desc, eq, gte, lt, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { formatAmount } from '@/lib/money'

import { pageOffset } from '../common'
import { formatOptional } from './format'
import type { AdminCashQuery, AdminPaymentWebhookQuery } from './schema'
import { FiatOrderType } from './schema'

function cashFilters(query: z.infer<typeof AdminCashQuery>) {
  const filters: SQL[] = []
  if (query.currency) {
    filters.push(eq(schema.currency.code, query.currency.toUpperCase()))
  }
  if (query.from) {
    filters.push(gte(schema.cryptoDeposit.createdAt, new Date(query.from)))
  }
  if (query.providerId) {
    filters.push(eq(schema.cryptoDeposit.providerId, query.providerId))
  }
  if (query.status) {
    filters.push(eq(schema.cryptoDeposit.status, query.status))
  }
  if (query.to) {
    filters.push(lt(schema.cryptoDeposit.createdAt, new Date(query.to)))
  }
  if (query.userId) {
    filters.push(eq(schema.cryptoDeposit.userId, query.userId))
  }
  return filters
}

function fiatOrderFilters(query: z.infer<typeof AdminCashQuery>) {
  const filters: SQL[] = []
  if (query.currency) {
    filters.push(eq(schema.currency.code, query.currency.toUpperCase()))
  }
  if (query.from) {
    filters.push(gte(schema.fiatOrder.createdAt, new Date(query.from)))
  }
  if (query.providerId) {
    filters.push(eq(schema.fiatOrder.providerId, query.providerId))
  }
  if (query.status) {
    filters.push(eq(schema.fiatOrder.status, query.status))
  }
  if (query.to) {
    filters.push(lt(schema.fiatOrder.createdAt, new Date(query.to)))
  }
  if (query.userId) {
    filters.push(eq(schema.fiatOrder.userId, query.userId))
  }
  return filters
}

export async function listCryptoDeposits(
  db: Db,
  query: z.infer<typeof AdminCashQuery>,
) {
  const filters = cashFilters(query)
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        currency: schema.currency,
        deposit: schema.cryptoDeposit,
        provider: schema.paymentProvider,
        route: schema.cryptoRoute,
      })
      .from(schema.cryptoDeposit)
      .innerJoin(
        schema.currency,
        eq(schema.currency.code, schema.cryptoDeposit.currencyCode),
      )
      .innerJoin(
        schema.paymentProvider,
        eq(schema.paymentProvider.id, schema.cryptoDeposit.providerId),
      )
      .innerJoin(
        schema.cryptoRoute,
        eq(schema.cryptoRoute.id, schema.cryptoDeposit.routeId),
      )
      .where(where)
      .orderBy(desc(schema.cryptoDeposit.createdAt))
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.cryptoDeposit)
      .innerJoin(
        schema.currency,
        eq(schema.currency.code, schema.cryptoDeposit.currencyCode),
      )
      .where(where),
  ])
  return {
    items: rows.map(({ currency, deposit, provider, route }) => ({
      actualAmount: formatOptional(deposit.actualAmount, currency.decimals),
      address: deposit.address,
      chain: deposit.chain,
      createdAt: deposit.createdAt.toISOString(),
      currency: currency.code,
      decimals: currency.decimals,
      expectedAmount: formatAmount(deposit.expectedAmount, currency.decimals),
      failureReason: deposit.failureReason,
      id: deposit.id,
      platformFee: formatAmount(deposit.platformFee, currency.decimals),
      providerCode: provider.code,
      providerId: provider.id,
      routeCode: route.code,
      status: deposit.status,
      symbol: deposit.symbol,
      txHash: deposit.txHash,
      updatedAt: deposit.updatedAt.toISOString(),
      userId: deposit.userId,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function listFiatOrders(
  db: Db,
  query: z.infer<typeof AdminCashQuery>,
) {
  const filters = fiatOrderFilters(query)
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        currency: schema.currency,
        order: schema.fiatOrder,
        provider: schema.paymentProvider,
        route: schema.fiatRoute,
      })
      .from(schema.fiatOrder)
      .innerJoin(
        schema.currency,
        eq(schema.currency.code, schema.fiatOrder.currencyCode),
      )
      .innerJoin(
        schema.paymentProvider,
        eq(schema.paymentProvider.id, schema.fiatOrder.providerId),
      )
      .innerJoin(
        schema.fiatRoute,
        eq(schema.fiatRoute.id, schema.fiatOrder.routeId),
      )
      .where(where)
      .orderBy(desc(schema.fiatOrder.createdAt))
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.fiatOrder)
      .innerJoin(
        schema.currency,
        eq(schema.currency.code, schema.fiatOrder.currencyCode),
      )
      .where(where),
  ])
  return {
    items: rows.map(({ currency, order, provider, route }) => ({
      amount: formatAmount(order.amount, currency.decimals),
      createdAt: order.createdAt.toISOString(),
      currency: currency.code,
      decimals: currency.decimals,
      failureReason: order.failureReason,
      id: order.id,
      payoutAmount: formatOptional(order.payoutAmount, currency.decimals),
      providerCode: provider.code,
      providerId: provider.id,
      routeCode: route.code,
      status: order.status,
      type: FiatOrderType.parse(order.type),
      updatedAt: order.updatedAt.toISOString(),
      userFee: formatAmount(order.userFee, currency.decimals),
      userId: order.userId,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function cryptoFeeSummary(
  db: Db,
  query: Pick<z.infer<typeof AdminCashQuery>, 'from' | 'to' | 'userId'>,
) {
  const depositFilters: SQL[] = [eq(schema.cryptoDeposit.status, 'succeeded')]
  const withdrawalFilters: SQL[] = [
    eq(schema.cryptoWithdrawal.status, 'succeeded'),
  ]
  if (query.from) {
    depositFilters.push(
      gte(schema.cryptoDeposit.createdAt, new Date(query.from)),
    )
    withdrawalFilters.push(
      gte(schema.cryptoWithdrawal.createdAt, new Date(query.from)),
    )
  }
  if (query.to) {
    depositFilters.push(lt(schema.cryptoDeposit.createdAt, new Date(query.to)))
    withdrawalFilters.push(
      lt(schema.cryptoWithdrawal.createdAt, new Date(query.to)),
    )
  }
  if (query.userId) {
    depositFilters.push(eq(schema.cryptoDeposit.userId, query.userId))
    withdrawalFilters.push(eq(schema.cryptoWithdrawal.userId, query.userId))
  }
  const [deposits, withdrawals, currencies] = await Promise.all([
    db
      .select({
        currency: schema.cryptoDeposit.currencyCode,
        fee: sql<string>`coalesce(sum(${schema.cryptoDeposit.platformFee}), 0)::text`,
      })
      .from(schema.cryptoDeposit)
      .where(and(...depositFilters))
      .groupBy(schema.cryptoDeposit.currencyCode),
    db
      .select({
        currency: schema.cryptoWithdrawal.currencyCode,
        platformFee: sql<string>`coalesce(sum(${schema.cryptoWithdrawal.platformFee}), 0)::text`,
        providerFee: sql<string>`coalesce(sum(${schema.cryptoWithdrawal.providerFee}), 0)::text`,
      })
      .from(schema.cryptoWithdrawal)
      .where(and(...withdrawalFilters))
      .groupBy(schema.cryptoWithdrawal.currencyCode),
    db.query.currency.findMany({
      columns: { code: true, decimals: true },
    }),
  ])
  const decimals = new Map(currencies.map((row) => [row.code, row.decimals]))
  const summary = new Map<
    string,
    {
      depositPlatformFee: bigint
      providerFee: bigint
      withdrawalPlatformFee: bigint
    }
  >()
  function bucket(currency: string) {
    const current = summary.get(currency) ?? {
      depositPlatformFee: 0n,
      providerFee: 0n,
      withdrawalPlatformFee: 0n,
    }
    summary.set(currency, current)
    return current
  }
  for (const row of deposits) {
    bucket(row.currency).depositPlatformFee += BigInt(row.fee)
  }
  for (const row of withdrawals) {
    const current = bucket(row.currency)
    current.providerFee += BigInt(row.providerFee)
    current.withdrawalPlatformFee += BigInt(row.platformFee)
  }
  return {
    items: [...summary.entries()].map(([currency, values]) => {
      const scale = decimals.get(currency) ?? 0
      return {
        currency,
        decimals: scale,
        depositPlatformFee: formatAmount(values.depositPlatformFee, scale),
        providerFee: formatAmount(values.providerFee, scale),
        withdrawalPlatformFee: formatAmount(
          values.withdrawalPlatformFee,
          scale,
        ),
      }
    }),
  }
}

export async function listWebhookEvents(
  db: Db,
  query: z.infer<typeof AdminPaymentWebhookQuery>,
) {
  const filters: SQL[] = []
  if (query.eventType) {
    filters.push(eq(schema.paymentWebhookEvent.eventType, query.eventType))
  }
  if (query.processingStatus) {
    filters.push(
      eq(schema.paymentWebhookEvent.processingStatus, query.processingStatus),
    )
  }
  if (query.providerId) {
    filters.push(eq(schema.paymentWebhookEvent.providerId, query.providerId))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        event: schema.paymentWebhookEvent,
        provider: schema.paymentProvider,
      })
      .from(schema.paymentWebhookEvent)
      .innerJoin(
        schema.paymentProvider,
        eq(schema.paymentProvider.id, schema.paymentWebhookEvent.providerId),
      )
      .where(where)
      .orderBy(desc(schema.paymentWebhookEvent.receivedAt))
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.paymentWebhookEvent)
      .where(where),
  ])
  return {
    items: rows.map(({ event, provider }) => ({
      eventType: event.eventType,
      id: event.id,
      processedAt: event.processedAt?.toISOString() ?? null,
      processingError: event.processingError,
      processingStatus: event.processingStatus,
      providerCode: provider.code,
      providerId: provider.id,
      receivedAt: event.receivedAt.toISOString(),
      signatureValid: event.signatureValid,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}
