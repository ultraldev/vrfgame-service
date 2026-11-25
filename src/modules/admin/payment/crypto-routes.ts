import { randomUUID } from 'node:crypto'

import { and, desc, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { domainError } from '@/lib/domain-errors'
import { formatAmount, parseAmount } from '@/lib/money'

import { pageOffset } from '../common'
import { formatOptional, optionalAmount } from './format'
import {
  assertProviderCapabilities,
  assertRouteBounds,
  providerRow,
  routeBounds,
} from './route-shared'
import type {
  AdminCreateCryptoRoute,
  AdminCryptoRoutesQuery,
  AdminUpdateCryptoRoute,
} from './schema'

export async function getCryptoRoute(db: Db, routeId: string) {
  const row = await db
    .select({
      currency: schema.currency,
      provider: schema.paymentProvider,
      route: schema.cryptoRoute,
    })
    .from(schema.cryptoRoute)
    .innerJoin(
      schema.currency,
      eq(schema.currency.code, schema.cryptoRoute.currencyCode),
    )
    .innerJoin(
      schema.paymentProvider,
      eq(schema.paymentProvider.id, schema.cryptoRoute.providerId),
    )
    .where(eq(schema.cryptoRoute.id, routeId))
    .limit(1)
    .then((rows) => rows[0])
  if (!row) {
    throw domainError(404, 'Crypto route not found')
  }
  const { currency, provider, route } = row
  return {
    chain: route.chain,
    code: route.code,
    createdAt: route.createdAt.toISOString(),
    currency: currency.code,
    decimals: currency.decimals,
    depositEnabled: route.depositEnabled,
    depositFeeRateBps: route.depositFeeRateBps,
    enabled: route.enabled,
    id: route.id,
    maxDepositAmount: formatOptional(route.maxDepositAmount, currency.decimals),
    maxWithdrawAmount: formatOptional(
      route.maxWithdrawAmount,
      currency.decimals,
    ),
    minDepositAmount: formatOptional(route.minDepositAmount, currency.decimals),
    minWithdrawAmount: formatOptional(
      route.minWithdrawAmount,
      currency.decimals,
    ),
    payoutFeeFixed: formatAmount(route.payoutFeeFixed, currency.decimals),
    priority: route.priority,
    providerCode: provider.code,
    providerId: provider.id,
    providerName: provider.name,
    reviewWithdrawAmount: formatOptional(
      route.reviewWithdrawAmount,
      currency.decimals,
    ),
    symbol: route.symbol,
    updatedAt: route.updatedAt.toISOString(),
    withdrawalEnabled: route.withdrawalEnabled,
  }
}

export async function listCryptoRoutes(
  db: Db,
  query: z.infer<typeof AdminCryptoRoutesQuery>,
) {
  const filters: SQL[] = []
  if (query.currency) {
    filters.push(
      eq(schema.cryptoRoute.currencyCode, query.currency.toUpperCase()),
    )
  }
  if (query.enabled !== undefined) {
    filters.push(eq(schema.cryptoRoute.enabled, query.enabled))
  }
  if (query.providerId) {
    filters.push(eq(schema.cryptoRoute.providerId, query.providerId))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        currency: schema.currency,
        provider: schema.paymentProvider,
        route: schema.cryptoRoute,
      })
      .from(schema.cryptoRoute)
      .innerJoin(
        schema.currency,
        eq(schema.currency.code, schema.cryptoRoute.currencyCode),
      )
      .innerJoin(
        schema.paymentProvider,
        eq(schema.paymentProvider.id, schema.cryptoRoute.providerId),
      )
      .where(where)
      .orderBy(
        desc(schema.cryptoRoute.priority),
        desc(schema.cryptoRoute.createdAt),
      )
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.cryptoRoute)
      .where(where),
  ])
  return {
    items: rows.map(({ currency, provider, route }) => ({
      chain: route.chain,
      code: route.code,
      createdAt: route.createdAt.toISOString(),
      currency: currency.code,
      decimals: currency.decimals,
      depositEnabled: route.depositEnabled,
      depositFeeRateBps: route.depositFeeRateBps,
      enabled: route.enabled,
      id: route.id,
      maxDepositAmount: formatOptional(
        route.maxDepositAmount,
        currency.decimals,
      ),
      maxWithdrawAmount: formatOptional(
        route.maxWithdrawAmount,
        currency.decimals,
      ),
      minDepositAmount: formatOptional(
        route.minDepositAmount,
        currency.decimals,
      ),
      minWithdrawAmount: formatOptional(
        route.minWithdrawAmount,
        currency.decimals,
      ),
      payoutFeeFixed: formatAmount(route.payoutFeeFixed, currency.decimals),
      priority: route.priority,
      providerCode: provider.code,
      providerId: provider.id,
      providerName: provider.name,
      reviewWithdrawAmount: formatOptional(
        route.reviewWithdrawAmount,
        currency.decimals,
      ),
      symbol: route.symbol,
      updatedAt: route.updatedAt.toISOString(),
      withdrawalEnabled: route.withdrawalEnabled,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function createCryptoRoute(
  db: Db,
  input: z.infer<typeof AdminCreateCryptoRoute>,
) {
  const active = await findCurrency(db, input.currency)
  if (active.type !== 'crypto') {
    throw domainError(400, 'Crypto route requires a crypto currency')
  }
  const provider = await providerRow(db, input.providerId)
  if (input.depositEnabled && !provider.depositEnabled) {
    throw domainError(400, 'Deposits are disabled for this payment provider')
  }
  if (input.withdrawalEnabled && !provider.withdrawalEnabled) {
    throw domainError(400, 'Withdrawals are disabled for this payment provider')
  }
  const bounds = {
    maxDepositAmount:
      optionalAmount(input.maxDepositAmount, active.decimals) ?? null,
    maxWithdrawAmount:
      optionalAmount(input.maxWithdrawAmount, active.decimals) ?? null,
    minDepositAmount:
      optionalAmount(input.minDepositAmount, active.decimals) ?? null,
    minWithdrawAmount:
      optionalAmount(input.minWithdrawAmount, active.decimals) ?? null,
    reviewWithdrawAmount:
      optionalAmount(input.reviewWithdrawAmount, active.decimals) ?? null,
  }
  assertRouteBounds(bounds)
  const payoutFeeFixed = parseAmount(input.payoutFeeFixed, active.decimals)
  const [created] = await db
    .insert(schema.cryptoRoute)
    .values({
      ...bounds,
      chain: input.chain,
      code: input.code,
      currencyCode: active.code,
      depositEnabled: input.depositEnabled,
      depositFeeRateBps: input.depositFeeRateBps,
      enabled: input.enabled,
      id: randomUUID(),
      payoutFeeFixed,
      priority: input.priority,
      providerId: provider.id,
      symbol: input.symbol,
      withdrawalEnabled: input.withdrawalEnabled,
    })
    .returning({ id: schema.cryptoRoute.id })
  if (!created) {
    throw new Error('Failed to create crypto route')
  }
  return getCryptoRoute(db, created.id)
}

export async function updateCryptoRoute(
  db: Db,
  routeId: string,
  input: z.infer<typeof AdminUpdateCryptoRoute>,
) {
  const existing = await db.query.cryptoRoute.findFirst({
    where: eq(schema.cryptoRoute.id, routeId),
  })
  if (!existing) {
    throw domainError(404, 'Crypto route not found')
  }
  const active = await findCurrency(db, existing.currencyCode)
  const provider = input.providerId
    ? await providerRow(db, input.providerId)
    : await providerRow(db, existing.providerId)
  const bounds = routeBounds(input, existing, active.decimals)
  assertRouteBounds(bounds)
  assertProviderCapabilities(
    provider,
    input.depositEnabled ?? existing.depositEnabled,
    input.withdrawalEnabled ?? existing.withdrawalEnabled,
  )
  const [updated] = await db
    .update(schema.cryptoRoute)
    .set({
      ...bounds,
      ...(input.chain === undefined ? {} : { chain: input.chain }),
      ...(input.depositEnabled === undefined
        ? {}
        : { depositEnabled: input.depositEnabled }),
      ...(input.depositFeeRateBps === undefined
        ? {}
        : { depositFeeRateBps: input.depositFeeRateBps }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.payoutFeeFixed === undefined
        ? {}
        : {
            payoutFeeFixed: parseAmount(input.payoutFeeFixed, active.decimals),
          }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      ...(input.providerId === undefined
        ? {}
        : { providerId: input.providerId }),
      ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
      ...(input.withdrawalEnabled === undefined
        ? {}
        : { withdrawalEnabled: input.withdrawalEnabled }),
      updatedAt: new Date(),
    })
    .where(eq(schema.cryptoRoute.id, routeId))
    .returning({ id: schema.cryptoRoute.id })
  if (!updated) {
    throw domainError(404, 'Crypto route not found')
  }
  return getCryptoRoute(db, updated.id)
}

export async function deleteCryptoRoute(db: Db, routeId: string) {
  const [usedDeposit] = await db
    .select({ id: schema.cryptoDeposit.id })
    .from(schema.cryptoDeposit)
    .where(eq(schema.cryptoDeposit.routeId, routeId))
    .limit(1)
  const [usedWithdrawal] = await db
    .select({ id: schema.cryptoWithdrawal.id })
    .from(schema.cryptoWithdrawal)
    .where(eq(schema.cryptoWithdrawal.routeId, routeId))
    .limit(1)
  if (usedDeposit || usedWithdrawal) {
    throw domainError(409, 'Crypto route is referenced by payment orders')
  }
  const [deleted] = await db
    .delete(schema.cryptoRoute)
    .where(eq(schema.cryptoRoute.id, routeId))
    .returning({ id: schema.cryptoRoute.id })
  if (!deleted) {
    throw domainError(404, 'Crypto route not found')
  }
  return deleted
}
