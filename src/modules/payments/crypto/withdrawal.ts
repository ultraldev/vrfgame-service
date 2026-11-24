import { randomUUID } from 'node:crypto'

import { and, desc, eq, lt, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import * as schema from '@/db/schema'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import {
  badRequest,
  conflict,
  notFound,
  serviceUnavailable,
} from '@/lib/domain-errors'
import { findErrorCode } from '@/lib/errors'
import { formatAmount, parseAmount } from '@/lib/money'
import {
  assertWithdrawalAllowed,
  assertWithdrawalWithinDailyLimitInTransaction,
} from '@/modules/risk/service'
import { assertWageringAllowedInTransaction } from '@/modules/risk/wagering'
import { lockInTransaction } from '@/modules/wallet/ledger'
import { ensureWallet, publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { requireEnabledCryptoRoute } from '../service'
import { hashPaymentRequest } from '../util'
import type { WithdrawalHistoryFilters } from './schema'
import { providerRequest, withdrawalResponse } from './withdrawal-helpers'
import { CryptoWithdrawalLifecycle } from './withdrawal-lifecycle'

const FEE_CACHE_MS = 10_000
const FEE_CACHE_LIMIT = 256

interface RequestWithdrawalInput {
  address: string
  amount: string
  currency: string
  idempotencyKey: string
}

interface FeeQuote {
  expiresAt: number
  platformFee: bigint
  providerFee: bigint
  receiveAmount: bigint
}

export class CryptoWithdrawalService extends CryptoWithdrawalLifecycle {
  /**
   * Fee quotes expire after `FEE_CACHE_MS`, but an expired entry used to stay in
   * the map forever: the key contains the requested amount, so every distinct
   * amount a player typed added a permanent entry. Expired entries are now
   * pruned before inserting, and the map is capped as a backstop.
   */
  private readonly feeCache = new Map<string, FeeQuote>()

  async getConfig(requestedCurrency = 'USDT') {
    const selection = await requireEnabledCryptoRoute(
      this.db,
      requestedCurrency,
      'withdrawal',
    )
    const { currency, provider, route } = selection
    const adapter = this.providers.require(provider.code)
    return {
      chain: route.chain,
      configured: adapter.isConfigured(),
      currency: currency.code,
      decimals: currency.decimals,
      maxWithdrawAmount:
        route.maxWithdrawAmount === null
          ? null
          : formatAmount(route.maxWithdrawAmount, currency.decimals),
      minWithdrawAmount:
        route.minWithdrawAmount === null
          ? null
          : formatAmount(route.minWithdrawAmount, currency.decimals),
      platformFee: formatAmount(route.payoutFeeFixed, currency.decimals),
      providerCode: provider.code,
      providerName: provider.name,
      symbol: route.symbol,
    }
  }

  async getFee(requestedCurrency: string, amountRaw: string) {
    const selection = await requireEnabledCryptoRoute(
      this.db,
      requestedCurrency,
      'withdrawal',
    )
    const { currency, provider, route } = selection
    const adapter = this.providers.require(provider.code)
    if (!adapter.isConfigured()) {
      throw serviceUnavailable(
        `Payment provider '${provider.code}' is not configured`,
      )
    }
    const amount = parseAmount(amountRaw, currency.decimals)
    CryptoWithdrawalService.assertRouteAmount(amount, route)
    const cacheKey = `${route.providerId}:${route.id}:${amount}`
    const now = Date.now()
    const cached = this.feeCache.get(cacheKey)
    const quote =
      cached && cached.expiresAt > now
        ? cached
        : await adapter.quoteWithdrawal(
            providerRequest(route, currency, amount),
          )
    if (!cached || cached.expiresAt <= now) {
      this.pruneFeeCache(now)
      this.feeCache.set(cacheKey, {
        expiresAt: now + FEE_CACHE_MS,
        platformFee: quote.platformFee,
        providerFee: quote.providerFee,
        receiveAmount: quote.receiveAmount,
      })
    }
    const expiresAt =
      cached && cached.expiresAt > now ? cached.expiresAt : now + FEE_CACHE_MS
    return {
      amount: formatAmount(amount, currency.decimals),
      chain: route.chain,
      currency: currency.code,
      expiresAt: new Date(expiresAt).toISOString(),
      fee: formatAmount(quote.providerFee, currency.decimals),
      platformFee: formatAmount(quote.platformFee, currency.decimals),
      quotedAt: new Date(now).toISOString(),
      receiveAmount: formatAmount(quote.receiveAmount, currency.decimals),
    }
  }

  async request(input: RequestWithdrawalInput, userId: string) {
    await assertWithdrawalAllowed(this.db, userId)
    const selection = await requireEnabledCryptoRoute(
      this.db,
      input.currency,
      'withdrawal',
    )
    const { currency, provider, route } = selection
    const adapter = this.providers.require(provider.code)
    if (!adapter.isConfigured()) {
      throw serviceUnavailable(
        `Payment provider '${provider.code}' is not configured`,
      )
    }
    if (!adapter.isValidAddress(route.chain, input.address)) {
      throw badRequest('Invalid withdrawal address')
    }
    const amount = parseAmount(input.amount, currency.decimals)
    CryptoWithdrawalService.assertRouteAmount(amount, route)
    const requestHash = hashPaymentRequest({
      address: input.address,
      amount,
      currency: currency.code,
      provider: provider.code,
      route: route.code,
    })
    const existing = await this.db.query.cryptoWithdrawal.findFirst({
      where: and(
        eq(schema.cryptoWithdrawal.userId, userId),
        eq(schema.cryptoWithdrawal.idempotencyKey, input.idempotencyKey),
      ),
    })
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw conflict(
          'Idempotency key was already used with different parameters',
        )
      }
      return withdrawalResponse(this.db, existing)
    }

    const quote = await adapter.quoteWithdrawal(
      providerRequest(route, currency, amount),
    )
    const wallet = await ensureWallet(this.db, userId, currency.code)
    const withdrawalId = randomUUID()
    // Crypto routes carry a manual-review threshold just like fiat routes, but
    // it was never read: a large crypto payout skipped the review gate that the
    // fiat flow enforces.
    const review =
      route.reviewWithdrawAmount !== null &&
      amount >= route.reviewWithdrawAmount

    try {
      const result = await this.db.transaction(async (tx) => {
        await assertWithdrawalWithinDailyLimitInTransaction(
          tx,
          userId,
          currency.code,
          amount,
        )
        await assertWageringAllowedInTransaction(
          tx,
          userId,
          currency.code,
          amount,
          this.wagering,
        )
        const hold = await lockInTransaction(tx, {
          amount,
          idempotencyKey: `crypto-withdrawal:${withdrawalId}:lock`,
          reference: {
            referenceId: withdrawalId,
            referenceType: WALLET_REFERENCES.withdrawLock,
          },
          walletId: wallet.id,
        })
        const [created] = await tx
          .insert(schema.cryptoWithdrawal)
          .values({
            amount,
            chain: route.chain,
            currencyCode: currency.code,
            fee: quote.providerFee,
            feeQuotedAt: new Date(),
            id: withdrawalId,
            idempotencyKey: input.idempotencyKey,
            ledgerLockTransactionId: hold.transactionId,
            platformFee: quote.platformFee,
            providerFee: 0n,
            providerId: provider.id,
            quotedFee: quote.providerFee,
            requestHash,
            routeId: route.id,
            status: review ? 'pending_review' : 'queued',
            symbol: route.symbol,
            toAddress: input.address,
            userId,
            walletId: wallet.id,
          })
          .returning()
        if (!created) {
          throw new Error('Failed to create withdrawal')
        }
        return created
      })
      await publishWalletBalance(this.redis, this.db, userId, currency.code)
      return withdrawalResponse(this.db, result)
    } catch (error) {
      if (findErrorCode(error) !== '23505') {
        throw error
      }
      const replay = await this.db.query.cryptoWithdrawal.findFirst({
        where: and(
          eq(schema.cryptoWithdrawal.userId, userId),
          eq(schema.cryptoWithdrawal.idempotencyKey, input.idempotencyKey),
        ),
      })
      if (!replay) {
        throw error
      }
      if (replay.requestHash !== requestHash) {
        throw conflict(
          'Idempotency key was already used with different parameters',
        )
      }
      return withdrawalResponse(this.db, replay)
    }
  }

  async getWithdrawal(userId: string, withdrawalId: string) {
    const row = await this.db.query.cryptoWithdrawal.findFirst({
      where: and(
        eq(schema.cryptoWithdrawal.id, withdrawalId),
        eq(schema.cryptoWithdrawal.userId, userId),
      ),
    })
    if (!row) {
      throw notFound('Withdrawal not found')
    }
    return withdrawalResponse(this.db, row)
  }

  async listWithdrawals(userId: string, query: WithdrawalHistoryFilters) {
    const filters: SQL[] = [eq(schema.cryptoWithdrawal.userId, userId)]
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor)
      const createdAt = new Date(cursor.createdAt)
      const condition = or(
        lt(schema.cryptoWithdrawal.createdAt, createdAt),
        and(
          eq(schema.cryptoWithdrawal.createdAt, createdAt),
          lt(schema.cryptoWithdrawal.id, cursor.id),
        ),
      )
      if (condition) {
        filters.push(condition)
      }
    }
    const rows = await this.db.query.cryptoWithdrawal.findMany({
      limit: query.limit + 1,
      orderBy: [
        desc(schema.cryptoWithdrawal.createdAt),
        desc(schema.cryptoWithdrawal.id),
      ],
      where: and(...filters),
    })
    const { nextCursor, page } = pageFromRows(rows, query.limit)
    return {
      items: await Promise.all(
        page.map((row) => withdrawalResponse(this.db, row)),
      ),
      nextCursor,
    }
  }

  /**
   * Operator approval for a withdrawal that breached the route's review
   * threshold. Until this existed the `pending_review` status was unreachable
   * from `request()` and, once reached, had no exit at all.
   */
  async approveReview(withdrawalId: string) {
    const [approved] = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.cryptoWithdrawal)
        .where(eq(schema.cryptoWithdrawal.id, withdrawalId))
        .for('update')
      if (!locked) {
        throw notFound('Withdrawal not found')
      }
      if (locked.status !== 'pending_review') {
        throw badRequest('Withdrawal is not awaiting review')
      }
      // The withdrawal may have been sitting in review long enough for the
      // player's risk state to change, so the exclusion gate is re-checked.
      await assertWithdrawalAllowed(tx, locked.userId)
      return tx
        .update(schema.cryptoWithdrawal)
        .set({ failureReason: null, status: 'queued' })
        .where(
          and(
            eq(schema.cryptoWithdrawal.id, withdrawalId),
            eq(schema.cryptoWithdrawal.status, 'pending_review'),
          ),
        )
        .returning()
    })
    if (!approved) {
      throw new Error('Failed to approve crypto withdrawal')
    }
    return withdrawalResponse(this.db, approved)
  }

  async rejectReview(withdrawalId: string, reason?: string) {
    const row = await this.db.query.cryptoWithdrawal.findFirst({
      where: eq(schema.cryptoWithdrawal.id, withdrawalId),
    })
    if (!row) {
      throw notFound('Withdrawal not found')
    }
    if (row.status !== 'pending_review') {
      throw badRequest('Withdrawal is not awaiting review')
    }
    await this.fail(withdrawalId, reason?.trim() || 'Rejected by operator')
    return this.getWithdrawal(row.userId, withdrawalId)
  }

  /**
   * Player-facing exit for a withdrawal held for review. Mirrors the fiat
   * payout cancel path so the funds are not locked indefinitely if the player
   * changes their mind.
   */
  async cancel(withdrawalId: string, userId: string) {
    const row = await this.db.query.cryptoWithdrawal.findFirst({
      where: and(
        eq(schema.cryptoWithdrawal.id, withdrawalId),
        eq(schema.cryptoWithdrawal.userId, userId),
      ),
    })
    if (!row) {
      throw notFound('Withdrawal not found')
    }
    if (row.status !== 'pending_review') {
      throw badRequest('Only withdrawals awaiting review can be cancelled')
    }
    await this.fail(withdrawalId, 'Cancelled by player')
    return this.getWithdrawal(userId, withdrawalId)
  }

  private static assertRouteAmount(
    amount: bigint,
    route: typeof schema.cryptoRoute.$inferSelect,
  ) {
    if (amount <= 0n) {
      throw badRequest('Withdrawal amount must be positive')
    }
    if (route.minWithdrawAmount !== null && amount < route.minWithdrawAmount) {
      throw badRequest('Withdrawal amount is below the route minimum')
    }
    if (route.maxWithdrawAmount !== null && amount > route.maxWithdrawAmount) {
      throw badRequest('Withdrawal amount exceeds the route maximum')
    }
  }

  /** Drops expired quotes so the cache cannot grow with distinct amounts. */
  private pruneFeeCache(now: number) {
    for (const [key, quote] of this.feeCache) {
      if (quote.expiresAt <= now) {
        this.feeCache.delete(key)
      }
    }
    if (this.feeCache.size >= FEE_CACHE_LIMIT) {
      this.feeCache.clear()
    }
  }
}
