import { randomUUID } from 'node:crypto'

import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import {
  badRequest,
  conflict,
  notFound,
  serviceUnavailable,
} from '@/lib/domain-errors'
import { errorMessage } from '@/lib/errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { ceilBps, formatAmount, parseAmount } from '@/lib/money'
import { assertDepositWithinDailyLimitInTransaction } from '@/modules/risk/service'
import {
  creditInTransaction,
  debitInTransaction,
} from '@/modules/wallet/ledger'
import { ensureWallet, publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import type { DepositEvent } from '../port'
import { findProviderById } from '../registry'
import type { CryptoProviders } from '../registry'
import { requireEnabledCryptoRoute } from '../service'
import { transitionSources } from '../state'
import { hashPaymentRequest } from '../util'
import { Deposit } from './schema'
import type { DepositHistoryFilters, DepositResponse } from './schema'

const ACTIVE_DEPOSIT_STATUSES = ['creating', 'pending', 'processing'] as const
const MAX_ACTIVE_DEPOSIT_ORDERS = 5
const MAX_RECONCILE_ATTEMPTS = 50

type CryptoDepositRow = typeof schema.cryptoDeposit.$inferSelect

interface CreateDepositInput {
  amount: string
  currency: string
  idempotencyKey: string
}

interface CryptoDepositServiceOptions {
  db: Db
  providers: CryptoProviders
  redis: Pick<Redis, 'publish'>
}

async function depositResponse(
  db: Db,
  row: CryptoDepositRow,
): Promise<DepositResponse> {
  const active = await findCurrency(db, row.currencyCode)
  const remainingSeconds = row.expiresAt
    ? Math.max(0, Math.ceil((row.expiresAt.getTime() - Date.now()) / 1000))
    : null
  return Deposit.parse({
    actualAmount:
      row.actualAmount === null
        ? null
        : formatAmount(row.actualAmount, active.decimals),
    address: row.address,
    appPayUrl: row.appPayUrl,
    chain: row.chain,
    createdAt: row.createdAt.toISOString(),
    currency: row.currencyCode,
    decimals: active.decimals,
    expectedAmount: formatAmount(row.expectedAmount, active.decimals),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    failureReason: row.failureReason,
    id: row.id,
    platformFee: formatAmount(row.platformFee, active.decimals),
    platformFeeRateBps: row.platformFeeRateBps,
    remainingSeconds,
    status: row.status,
    symbol: row.symbol,
    txHash: row.txHash,
    updatedAt: row.updatedAt.toISOString(),
  })
}

function assertDepositEventMatches(
  order: CryptoDepositRow,
  event: DepositEvent,
) {
  if (
    event.asset &&
    (order.chain !== event.asset.chain || order.symbol !== event.asset.symbol)
  ) {
    throw badRequest('Deposit callback asset mismatch')
  }
  if (
    order.address &&
    event.destination &&
    order.address !== event.destination
  ) {
    throw badRequest('Deposit callback address mismatch')
  }
  if (
    order.providerOrderId &&
    event.providerOrderId &&
    order.providerOrderId !== event.providerOrderId
  ) {
    throw badRequest('Deposit callback order mismatch')
  }
}

export class CryptoDepositService {
  private readonly db: Db
  private readonly providers: CryptoProviders
  private readonly redis: Pick<Redis, 'publish'>

  constructor(options: CryptoDepositServiceOptions) {
    this.db = options.db
    this.providers = options.providers
    this.redis = options.redis
  }

  async getConfig(requestedCurrency = 'USDT') {
    const selection = await requireEnabledCryptoRoute(
      this.db,
      requestedCurrency,
      'deposit',
    )
    const { currency, provider, route } = selection
    const adapter = this.providers.require(provider.code)
    return {
      chain: route.chain,
      configured: adapter.isConfigured(),
      currency: currency.code,
      decimals: currency.decimals,
      maxDepositAmount:
        route.maxDepositAmount === null
          ? null
          : formatAmount(route.maxDepositAmount, currency.decimals),
      minDepositAmount:
        route.minDepositAmount === null
          ? null
          : formatAmount(route.minDepositAmount, currency.decimals),
      platformFeeRateBps: route.depositFeeRateBps,
      providerCode: provider.code,
      providerName: provider.name,
      symbol: route.symbol,
    }
  }

  async create(input: CreateDepositInput, userId: string) {
    const selection = await requireEnabledCryptoRoute(
      this.db,
      input.currency,
      'deposit',
    )
    const { currency, provider, route } = selection
    const adapter = this.providers.require(provider.code)
    if (!adapter.isConfigured()) {
      throw serviceUnavailable(
        `Payment provider '${provider.code}' is not configured`,
      )
    }
    const amount = parseAmount(input.amount, currency.decimals)
    if (amount <= 0n) {
      throw badRequest('Deposit amount must be positive')
    }
    if (route.minDepositAmount !== null && amount < route.minDepositAmount) {
      throw badRequest('Deposit amount is below the route minimum')
    }
    if (route.maxDepositAmount !== null && amount > route.maxDepositAmount) {
      throw badRequest('Deposit amount exceeds the route maximum')
    }

    const requestHash = hashPaymentRequest({
      amount,
      currency: currency.code,
      provider: provider.code,
      route: route.code,
    })
    const existing = await this.db.query.cryptoDeposit.findFirst({
      where: and(
        eq(schema.cryptoDeposit.userId, userId),
        eq(schema.cryptoDeposit.idempotencyKey, input.idempotencyKey),
      ),
    })
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw conflict(
          'Idempotency key was already used with different parameters',
        )
      }
      return depositResponse(this.db, existing)
    }

    const orderId = randomUUID()
    const platformFee = ceilBps(amount, route.depositFeeRateBps)
    const [created] = await this.db.transaction(async (tx) => {
      await advisoryLock(
        tx,
        LOCK_KEYS.cryptoDepositOrders(userId, currency.code),
      )
      const activeOrders = await tx.query.cryptoDeposit.findMany({
        columns: { id: true },
        limit: MAX_ACTIVE_DEPOSIT_ORDERS,
        where: and(
          eq(schema.cryptoDeposit.userId, userId),
          inArray(schema.cryptoDeposit.status, [...ACTIVE_DEPOSIT_STATUSES]),
          or(
            isNull(schema.cryptoDeposit.expiresAt),
            sql`${schema.cryptoDeposit.expiresAt} >= now()`,
          ),
        ),
      })
      if (activeOrders.length >= MAX_ACTIVE_DEPOSIT_ORDERS) {
        throw badRequest(
          `You can have at most ${MAX_ACTIVE_DEPOSIT_ORDERS} active deposit orders`,
        )
      }
      return tx
        .insert(schema.cryptoDeposit)
        .values({
          chain: route.chain,
          currencyCode: currency.code,
          expectedAmount: amount,
          id: orderId,
          idempotencyKey: input.idempotencyKey,
          platformFee,
          platformFeeRateBps: route.depositFeeRateBps,
          providerId: provider.id,
          requestHash,
          requestId: orderId,
          routeId: route.id,
          status: 'creating',
          symbol: route.symbol,
          userId,
        })
        .onConflictDoNothing({
          target: [
            schema.cryptoDeposit.userId,
            schema.cryptoDeposit.idempotencyKey,
          ],
        })
        .returning()
    })

    if (!created) {
      const raced = await this.db.query.cryptoDeposit.findFirst({
        where: and(
          eq(schema.cryptoDeposit.userId, userId),
          eq(schema.cryptoDeposit.idempotencyKey, input.idempotencyKey),
        ),
      })
      if (!raced) {
        throw conflict('Deposit order claim failed')
      }
      if (raced.requestHash !== requestHash) {
        throw conflict(
          'Idempotency key was already used with different parameters',
        )
      }
      return depositResponse(this.db, raced)
    }

    try {
      const result = await adapter.createDeposit({
        amount,
        asset: { chain: route.chain, symbol: route.symbol },
        currency: currency.code,
        decimals: adapter.assetDecimals(currency.code) || currency.decimals,
        requestId: orderId,
      })
      const [updated] = await this.db
        .update(schema.cryptoDeposit)
        .set({
          address: result.address ?? undefined,
          appPayUrl: result.redirectUrl,
          expiresAt: result.expiresAt,
          providerOrderId: result.providerOrderId,
          providerPayload: result.providerPayload,
          status: 'pending',
        })
        .where(
          and(
            eq(schema.cryptoDeposit.id, orderId),
            eq(schema.cryptoDeposit.status, 'creating'),
          ),
        )
        .returning()
      if (!updated) {
        // A webhook or the reconciler already advanced this order; surface the
        // current state instead of overwriting a settled deposit.
        const current = await this.db.query.cryptoDeposit.findFirst({
          where: eq(schema.cryptoDeposit.id, orderId),
        })
        if (!current) {
          throw new Error('Failed to load deposit order')
        }
        return depositResponse(this.db, current)
      }
      return depositResponse(this.db, updated)
    } catch (error) {
      await this.db
        .update(schema.cryptoDeposit)
        .set({
          failureReason: errorMessage(error).slice(0, 500),
          status: 'failed',
        })
        .where(
          and(
            eq(schema.cryptoDeposit.id, orderId),
            eq(schema.cryptoDeposit.status, 'creating'),
          ),
        )
      throw error
    }
  }

  async getDeposit(userId: string, depositId: string) {
    const row = await this.db.query.cryptoDeposit.findFirst({
      where: and(
        eq(schema.cryptoDeposit.id, depositId),
        eq(schema.cryptoDeposit.userId, userId),
      ),
    })
    if (!row) {
      throw notFound('Deposit not found')
    }
    return depositResponse(this.db, row)
  }

  async listDeposits(userId: string, query: DepositHistoryFilters) {
    const filters: SQL[] = [eq(schema.cryptoDeposit.userId, userId)]
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor)
      const createdAt = new Date(cursor.createdAt)
      const condition = or(
        lt(schema.cryptoDeposit.createdAt, createdAt),
        and(
          eq(schema.cryptoDeposit.createdAt, createdAt),
          lt(schema.cryptoDeposit.id, cursor.id),
        ),
      )
      if (condition) {
        filters.push(condition)
      }
    }
    const rows = await this.db.query.cryptoDeposit.findMany({
      limit: query.limit + 1,
      orderBy: [
        desc(schema.cryptoDeposit.createdAt),
        desc(schema.cryptoDeposit.id),
      ],
      where: and(...filters),
    })
    const { nextCursor, page } = pageFromRows(rows, query.limit)
    return {
      items: await Promise.all(
        page.map((row) => depositResponse(this.db, row)),
      ),
      nextCursor,
    }
  }

  async expireDeposits() {
    const expired = await this.db
      .update(schema.cryptoDeposit)
      .set({ status: 'expired' })
      .where(
        and(
          eq(schema.cryptoDeposit.status, 'pending'),
          isNull(schema.cryptoDeposit.ledgerTransactionId),
          sql`${schema.cryptoDeposit.expiresAt} is not null and ${schema.cryptoDeposit.expiresAt} <= now()`,
        ),
      )
      .returning({ id: schema.cryptoDeposit.id })
    return expired.length
  }

  async reconcileDeposits() {
    const rows = await this.db.query.cryptoDeposit.findMany({
      limit: 20,
      orderBy: [schema.cryptoDeposit.createdAt],
      where: and(
        inArray(schema.cryptoDeposit.status, [
          'pending',
          'processing',
          'expired',
        ]),
        isNull(schema.cryptoDeposit.ledgerTransactionId),
        sql`${schema.cryptoDeposit.createdAt} >= now() - interval '24 hours'`,
        // Orders that keep failing to reconcile are not retried forever; the
        // recorded error lets an operator pick them up.
        lt(schema.cryptoDeposit.checkAttempts, MAX_RECONCILE_ATTEMPTS),
      ),
    })
    let processed = 0
    for (const row of rows) {
      // Each order is polled through the provider that created it. The previous
      // code compared against a single hard-coded provider id and skipped
      // everything else, so a second crypto provider's orders never reconciled.
      const adapter = await findProviderById(
        this.db,
        this.providers,
        row.providerId,
      )
      if (!adapter || !row.address || !adapter.isConfigured()) {
        continue
      }
      try {
        const event = await adapter.queryDeposit({
          address: row.address,
          createdAt: row.createdAt,
          currency: row.currencyCode,
          requestId: row.requestId,
        })
        if (event) {
          await this.handleDepositEvent(row.providerId, event)
          processed += 1
        }
        await this.db
          .update(schema.cryptoDeposit)
          .set({
            checkAttempts: sql`${schema.cryptoDeposit.checkAttempts} + 1`,
            lastCheckError: null,
            lastCheckedAt: new Date(),
          })
          .where(eq(schema.cryptoDeposit.id, row.id))
      } catch (error) {
        await this.db
          .update(schema.cryptoDeposit)
          .set({
            checkAttempts: sql`${schema.cryptoDeposit.checkAttempts} + 1`,
            lastCheckError: errorMessage(error).slice(0, 500),
            lastCheckedAt: new Date(),
          })
          .where(eq(schema.cryptoDeposit.id, row.id))
      }
    }
    return processed
  }

  private async findDepositForEvent(providerId: string, event: DepositEvent) {
    if (event.merchantOrderNo) {
      const order = await this.db.query.cryptoDeposit.findFirst({
        where: and(
          eq(schema.cryptoDeposit.providerId, providerId),
          eq(schema.cryptoDeposit.requestId, event.merchantOrderNo),
        ),
      })
      if (order) {
        return order
      }
    }
    if (event.providerOrderId) {
      const order = await this.db.query.cryptoDeposit.findFirst({
        where: and(
          eq(schema.cryptoDeposit.providerId, providerId),
          eq(schema.cryptoDeposit.providerOrderId, event.providerOrderId),
        ),
      })
      if (order) {
        return order
      }
    }
    if (event.destination) {
      // Deposit addresses are reused across orders, so matching only on the
      // address can credit the wrong order. Accept the match only when exactly
      // one order is still open on that address; otherwise the operator must
      // reconcile manually.
      const matches = await this.db.query.cryptoDeposit.findMany({
        limit: 2,
        where: and(
          eq(schema.cryptoDeposit.providerId, providerId),
          eq(schema.cryptoDeposit.address, event.destination),
          inArray(schema.cryptoDeposit.status, [...ACTIVE_DEPOSIT_STATUSES]),
        ),
      })
      if (matches.length === 1) {
        return matches[0] ?? null
      }
      if (matches.length > 1) {
        throw conflict(
          'Multiple open deposits share this address; reconciliation is ambiguous',
        )
      }
    }
    return null
  }

  async handleDepositEvent(providerId: string, event: DepositEvent) {
    const order = await this.findDepositForEvent(providerId, event)
    if (!order) {
      throw notFound('Deposit order not found')
    }
    assertDepositEventMatches(order, event)

    const amount = event.amount ?? 0n
    if (event.status !== 'succeeded') {
      await this.recordProgressEvent(order, event, amount)
      return
    }
    if (!event.providerTxId || amount <= 0n || !event.destination) {
      throw badRequest('Completed deposit callback is missing transaction data')
    }
    const existingByTx = await this.db.query.cryptoDeposit.findFirst({
      where: and(
        eq(schema.cryptoDeposit.providerId, providerId),
        eq(schema.cryptoDeposit.providerTxId, event.providerTxId),
      ),
    })
    if (existingByTx && existingByTx.id !== order.id) {
      throw conflict('Provider deposit transaction was already used')
    }

    const settlement = await this.settleDeposit(
      providerId,
      order,
      event,
      amount,
    )
    if (settlement.mutation) {
      await publishWalletBalance(
        this.redis,
        this.db,
        settlement.userId,
        order.currencyCode,
      )
    }
  }

  private async recordProgressEvent(
    order: CryptoDepositRow,
    event: DepositEvent,
    amount: bigint,
  ) {
    const next = event.status === 'failed' ? 'failed' : 'processing'
    // A late `processing` callback must not move a settled or expired order
    // backwards; the WHERE clause repeats the state machine guard.
    const sources = transitionSources('cryptoDeposit', next)
    if (sources.length === 0) {
      return
    }
    await this.db
      .update(schema.cryptoDeposit)
      .set({
        actualAmount: amount > 0n ? amount : order.actualAmount,
        address: event.destination ?? order.address,
        failureReason:
          event.status === 'failed'
            ? (event.failureReason ?? 'Crypto deposit failed').slice(0, 500)
            : null,
        providerOrderId: event.providerOrderId ?? order.providerOrderId,
        status: next,
      })
      .where(
        and(
          eq(schema.cryptoDeposit.id, order.id),
          inArray(schema.cryptoDeposit.status, sources),
        ),
      )
  }

  private settleDeposit(
    providerId: string,
    order: CryptoDepositRow,
    event: DepositEvent,
    amount: bigint,
  ) {
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.cryptoDeposit)
        .where(eq(schema.cryptoDeposit.id, order.id))
        .for('update')
      if (!locked) {
        throw notFound('Deposit order not found')
      }
      if (locked.status === 'succeeded' && locked.ledgerTransactionId) {
        return { mutation: null, userId: locked.userId }
      }
      if (locked.status === 'failed') {
        // `failed` is terminal for a deposit: the provider reported an
        // unrecoverable error, so a later `succeeded` event belongs to a
        // different order or is a duplicate of an already-settled transfer.
        return { mutation: null, userId: locked.userId }
      }
      await assertDepositWithinDailyLimitInTransaction(
        tx,
        locked.userId,
        locked.currencyCode,
        amount,
      )
      const wallet = await ensureWallet(tx, locked.userId, locked.currencyCode)
      const platformFee = ceilBps(amount, locked.platformFeeRateBps ?? 0)
      const mutation = await creditInTransaction(tx, {
        amount,
        idempotencyKey: `crypto-deposit:${providerId}:${event.providerTxId}`,
        reference: {
          referenceId: locked.id,
          referenceType: WALLET_REFERENCES.deposit,
        },
        walletId: wallet.id,
      })
      if (platformFee > 0n) {
        // The fee is actually charged, not merely recorded. Crediting the gross
        // amount first keeps the ledger a complete account of the flow.
        await debitInTransaction(tx, {
          amount: platformFee,
          idempotencyKey: `crypto-deposit:${providerId}:${event.providerTxId}:fee`,
          reference: {
            referenceId: locked.id,
            referenceType: WALLET_REFERENCES.depositFee,
          },
          walletId: wallet.id,
        })
      }
      await tx
        .update(schema.cryptoDeposit)
        .set({
          actualAmount: amount,
          address: event.destination ?? locked.address,
          failureReason: null,
          ledgerTransactionId: mutation.transactionId,
          platformFee,
          providerOrderId: event.providerOrderId ?? locked.providerOrderId,
          providerPayload: event.providerPayload,
          providerTxId: event.providerTxId,
          status: 'succeeded',
          txHash: event.txHash ?? null,
          walletId: wallet.id,
        })
        .where(eq(schema.cryptoDeposit.id, locked.id))
      return { mutation, userId: locked.userId }
    })
  }
}
