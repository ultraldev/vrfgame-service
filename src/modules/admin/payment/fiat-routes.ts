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
  AdminCreateFiatRoute,
  AdminFiatRoutesQuery,
  AdminUpdateFiatRoute,
} from './schema'

export async function getFiatRoute(db: Db, routeId: string) {
  const row = await db
    .select({
      currency: schema.currency,
      provider: schema.paymentProvider,
      route: schema.fiatRoute,
    })
    .from(schema.fiatRoute)
    .innerJoin(
      schema.currency,
      eq(schema.currency.code, schema.fiatRoute.currencyCode),
    )
    .innerJoin(
      schema.paymentProvider,
      eq(schema.paymentProvider.id, schema.fiatRoute.providerId),
    )
    .where(eq(schema.fiatRoute.id, routeId))
    .limit(1)
    .then((rows) => rows[0])
  if (!row) {
    throw domainError(404, 'Fiat route not found')
  }
  const { currency, provider, route } = row
  return {
    billingRequired: route.billingRequired,
    code: route.code,
    country: route.country,
    createdAt: route.createdAt.toISOString(),
    currency: currency.code,
    decimals: currency.decimals,
    depositEnabled: route.depositEnabled,
    depositFeeFixed: formatAmount(route.depositFeeFixed, currency.decimals),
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
    paymentMethod: route.paymentMethod,
    payoutAccountType: route.payoutAccountType,
    payoutFeeFixed: formatAmount(route.payoutFeeFixed, currency.decimals),
    payoutFeeRateBps: route.payoutFeeRateBps,
    priority: route.priority,
    providerCode: provider.code,
    providerId: provider.id,
    providerName: provider.name,
    providerPaymentCode: route.providerPaymentCode,
    reviewWithdrawAmount: formatOptional(
      route.reviewWithdrawAmount,
      currency.decimals,
    ),
    updatedAt: route.updatedAt.toISOString(),
    withdrawalEnabled: route.withdrawalEnabled,
  }
}

export async function listFiatRoutes(
  db: Db,
  query: z.infer<typeof AdminFiatRoutesQuery>,
) {
  const filters: SQL[] = []
  if (query.currency) {
    filters.push(
      eq(schema.fiatRoute.currencyCode, query.currency.toUpperCase()),
    )
  }
  if (query.enabled !== undefined) {
    filters.push(eq(schema.fiatRoute.enabled, query.enabled))
  }
  if (query.providerId) {
    filters.push(eq(schema.fiatRoute.providerId, query.providerId))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        currency: schema.currency,
        provider: schema.paymentProvider,
        route: schema.fiatRoute,
      })
      .from(schema.fiatRoute)
      .innerJoin(
        schema.currency,
        eq(schema.currency.code, schema.fiatRoute.currencyCode),
      )
      .innerJoin(
        schema.paymentProvider,
        eq(schema.paymentProvider.id, schema.fiatRoute.providerId),
      )
      .where(where)
      .orderBy(
        desc(schema.fiatRoute.priority),
        desc(schema.fiatRoute.createdAt),
      )
      .limit(query.pageSize)
      .offset(pageOffset(query.page, query.pageSize)),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.fiatRoute)
      .where(where),
  ])
  return {
    items: rows.map(({ currency, provider, route }) => ({
      billingRequired: route.billingRequired,
      code: route.code,
      country: route.country,
      createdAt: route.createdAt.toISOString(),
      currency: currency.code,
      decimals: currency.decimals,
      depositEnabled: route.depositEnabled,
      depositFeeFixed: formatAmount(route.depositFeeFixed, currency.decimals),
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
      paymentMethod: route.paymentMethod,
      payoutAccountType: route.payoutAccountType,
      payoutFeeFixed: formatAmount(route.payoutFeeFixed, currency.decimals),
      payoutFeeRateBps: route.payoutFeeRateBps,
      priority: route.priority,
      providerCode: provider.code,
      providerId: provider.id,
      providerName: provider.name,
      providerPaymentCode: route.providerPaymentCode,
      reviewWithdrawAmount: formatOptional(
        route.reviewWithdrawAmount,
        currency.decimals,
      ),
      updatedAt: route.updatedAt.toISOString(),
      withdrawalEnabled: route.withdrawalEnabled,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function createFiatRoute(
  db: Db,
  input: z.infer<typeof AdminCreateFiatRoute>,
) {
  const active = await findCurrency(db, input.currency)
  if (active.type !== 'fiat') {
    throw domainError(400, 'Fiat route requires a fiat currency')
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
  const [created] = await db
    .insert(schema.fiatRoute)
    .values({
      ...bounds,
      billingRequired: input.billingRequired,
      code: input.code,
      country: input.country?.toUpperCase() ?? null,
      currencyCode: active.code,
      depositEnabled: input.depositEnabled,
      depositFeeFixed: parseAmount(input.depositFeeFixed, active.decimals),
      depositFeeRateBps: input.depositFeeRateBps,
      enabled: input.enabled,
      id: randomUUID(),
      paymentMethod: input.paymentMethod,
      payoutAccountType: input.payoutAccountType ?? null,
      payoutFeeFixed: parseAmount(input.payoutFeeFixed, active.decimals),
      payoutFeeRateBps: input.payoutFeeRateBps,
      priority: input.priority,
      providerId: provider.id,
      providerPaymentCode: input.providerPaymentCode,
      withdrawalEnabled: input.withdrawalEnabled,
    })
    .returning({ id: schema.fiatRoute.id })
  if (!created) {
    throw new Error('Failed to create fiat route')
  }
  return getFiatRoute(db, created.id)
}

function fiatRoutePatch(
  input: z.infer<typeof AdminUpdateFiatRoute>,
  decimals: number,
) {
  return {
    ...(input.billingRequired === undefined
      ? {}
      : { billingRequired: input.billingRequired }),
    ...(input.country === undefined
      ? {}
      : { country: input.country?.toUpperCase() ?? null }),
    ...(input.depositEnabled === undefined
      ? {}
      : { depositEnabled: input.depositEnabled }),
    ...(input.depositFeeFixed === undefined
      ? {}
      : { depositFeeFixed: parseAmount(input.depositFeeFixed, decimals) }),
    ...(input.depositFeeRateBps === undefined
      ? {}
      : { depositFeeRateBps: input.depositFeeRateBps }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.paymentMethod === undefined
      ? {}
      : { paymentMethod: input.paymentMethod }),
    ...(input.payoutAccountType === undefined
      ? {}
      : { payoutAccountType: input.payoutAccountType }),
    ...(input.payoutFeeFixed === undefined
      ? {}
      : { payoutFeeFixed: parseAmount(input.payoutFeeFixed, decimals) }),
    ...(input.payoutFeeRateBps === undefined
      ? {}
      : { payoutFeeRateBps: input.payoutFeeRateBps }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
    ...(input.providerId === undefined ? {} : { providerId: input.providerId }),
    ...(input.providerPaymentCode === undefined
      ? {}
      : { providerPaymentCode: input.providerPaymentCode }),
    ...(input.withdrawalEnabled === undefined
      ? {}
      : { withdrawalEnabled: input.withdrawalEnabled }),
  }
}

export async function updateFiatRoute(
  db: Db,
  routeId: string,
  input: z.infer<typeof AdminUpdateFiatRoute>,
) {
  const existing = await db.query.fiatRoute.findFirst({
    where: eq(schema.fiatRoute.id, routeId),
  })
  if (!existing) {
    throw domainError(404, 'Fiat route not found')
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
    .update(schema.fiatRoute)
    .set({
      ...bounds,
      ...fiatRoutePatch(input, active.decimals),
      updatedAt: new Date(),
    })
    .where(eq(schema.fiatRoute.id, routeId))
    .returning({ id: schema.fiatRoute.id })
  if (!updated) {
    throw domainError(404, 'Fiat route not found')
  }
  return getFiatRoute(db, updated.id)
}

export async function deleteFiatRoute(db: Db, routeId: string) {
  const [usedOrder] = await db
    .select({ id: schema.fiatOrder.id })
    .from(schema.fiatOrder)
    .where(eq(schema.fiatOrder.routeId, routeId))
    .limit(1)
  if (usedOrder) {
    throw domainError(409, 'Fiat route is referenced by payment orders')
  }
  const [deleted] = await db
    .delete(schema.fiatRoute)
    .where(eq(schema.fiatRoute.id, routeId))
    .returning({ id: schema.fiatRoute.id })
  if (!deleted) {
    throw domainError(404, 'Fiat route not found')
  }
  return deleted
}
