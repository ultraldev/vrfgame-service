import { createHash, randomUUID } from 'node:crypto'

import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import {
  badRequest,
  conflict,
  notFound,
  serviceUnavailable,
} from '@/lib/domain-errors'
import { errorMessage } from '@/lib/errors'

import type { CryptoDepositService } from './crypto/deposit'
import type { CryptoWithdrawalService } from './crypto/withdrawal'
import type { FiatDepositService } from './fiat/deposit'
import type { FiatPayoutService } from './fiat/payout'
import { handleRefundEvent } from './fiat/refund'
import type { PaymentEvent } from './port'
import type { CryptoProviders, FiatProviders } from './registry'
import { transitionSources } from './state'

type PaymentEventType = 'deposit' | 'refund' | 'withdrawal'

interface StoredPaymentEvent {
  dedupeKey: string
  eventType: PaymentEventType
  providerEventId?: string
  providerPayload: Record<string, unknown>
}

type StoredEventClaim =
  | { event: typeof schema.paymentWebhookEvent.$inferSelect; kind: 'claimed' }
  | { event: typeof schema.paymentWebhookEvent.$inferSelect; kind: 'duplicate' }

interface PaymentWebhookServiceOptions {
  cryptoDeposit: CryptoDepositService
  cryptoProviders: CryptoProviders
  cryptoWithdrawal: CryptoWithdrawalService
  db: Db
  fiatDeposit: FiatDepositService
  fiatPayout: FiatPayoutService
  fiatProviders: FiatProviders
  redis: Pick<Redis, 'publish'>
}

function payloadHash(payload: unknown) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

/** Provider-side identifier that makes a repeated callback a duplicate. */
function eventReference(event: PaymentEvent) {
  if (event.type === 'deposit') {
    return event.providerTxId ?? event.providerOrderId ?? event.merchantOrderNo
  }
  if (event.type === 'withdrawal') {
    return (
      event.providerBatchId ?? event.providerOrderId ?? event.merchantOrderNo
    )
  }
  return event.providerOrderId
}

/**
 * Builds the dedupe key for a rail-neutral event. It is derived only from port
 * fields, so a new provider needs no entry here.
 */
function storedEvent(event: PaymentEvent): StoredPaymentEvent {
  const reference = eventReference(event)
  return {
    dedupeKey: `${event.type}:${event.status}:${reference}`,
    eventType: event.type,
    providerEventId: reference || undefined,
    providerPayload: event.providerPayload,
  }
}

const STALE_PROCESSING_MS = 5 * 60 * 1000
/**
 * A callback that keeps failing is retried by the provider, not by us. Bounding
 * reclaim attempts stops a poisoned payload from being reprocessed forever.
 */
const MAX_EVENT_ATTEMPTS = 10

/**
 * Predicate that decides whether this worker may take ownership of an existing
 * event row. It is exported so its SQL can be asserted directly: the
 * atomicity of the claim depends on every clause being present in the single
 * UPDATE.
 */
export function claimableEventPredicate(
  providerId: string,
  dedupeKey: string,
  now = Date.now(),
) {
  const predicate = and(
    eq(schema.paymentWebhookEvent.providerId, providerId),
    eq(schema.paymentWebhookEvent.dedupeKey, dedupeKey),
    sql`${schema.paymentWebhookEvent.attemptCount} < ${MAX_EVENT_ATTEMPTS}`,
    or(
      inArray(
        schema.paymentWebhookEvent.processingStatus,
        transitionSources('webhookEvent', 'processing'),
      ),
      and(
        eq(schema.paymentWebhookEvent.processingStatus, 'processing'),
        // Rows claimed before this column existed have no `claimed_at`; they are
        // stale by definition and must stay re-claimable.
        or(
          isNull(schema.paymentWebhookEvent.claimedAt),
          lt(
            schema.paymentWebhookEvent.claimedAt,
            new Date(now - STALE_PROCESSING_MS),
          ),
        ),
      ),
    ),
  )
  if (!predicate) {
    throw new Error('Payment webhook claim predicate is empty')
  }
  return predicate
}

export function existingWebhookEventDisposition(
  processingStatus: string,
  attemptCount: number,
) {
  if (processingStatus === 'processed' || processingStatus === 'ignored') {
    return 'duplicate' as const
  }
  if (attemptCount >= MAX_EVENT_ATTEMPTS) {
    return 'exhausted' as const
  }
  if (processingStatus === 'processing') {
    return 'in_progress' as const
  }
  return 'retryable' as const
}

export class PaymentWebhookService {
  private readonly cryptoDeposit: CryptoDepositService
  private readonly cryptoProviders: CryptoProviders
  private readonly cryptoWithdrawal: CryptoWithdrawalService
  private readonly db: Db
  private readonly fiatDeposit: FiatDepositService
  private readonly fiatPayout: FiatPayoutService
  private readonly fiatProviders: FiatProviders
  private readonly redis: Pick<Redis, 'publish'>

  constructor(options: PaymentWebhookServiceOptions) {
    this.cryptoDeposit = options.cryptoDeposit
    this.cryptoProviders = options.cryptoProviders
    this.cryptoWithdrawal = options.cryptoWithdrawal
    this.db = options.db
    this.fiatDeposit = options.fiatDeposit
    this.fiatPayout = options.fiatPayout
    this.fiatProviders = options.fiatProviders
    this.redis = options.redis
  }

  /**
   * Single entry point for every provider on both rails. Adding a provider is a
   * registry entry, not a new method plus a new route plus a new switch branch.
   */
  async handle(
    providerCode: string,
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ) {
    const adapter =
      this.cryptoProviders.find(providerCode) ??
      this.fiatProviders.find(providerCode)
    if (!adapter) {
      throw notFound(`Unknown payment provider '${providerCode}'`)
    }
    if (!adapter.verifyWebhook(rawBody, headers)) {
      throw badRequest('Invalid payment callback signature')
    }
    const parsed = adapter.parseWebhook(rawBody)
    const provider = await this.provider(adapter.code)
    if (parsed.events.length === 0) {
      await this.recordIgnored(provider.id, parsed.payload)
      return { duplicate: false, ignored: true, processed: 0 }
    }

    let processed = 0
    let duplicate = false
    for (const event of parsed.events) {
      const stored = await this.storeEvent(provider.id, storedEvent(event))
      if (stored.kind === 'duplicate') {
        duplicate = true
        continue
      }
      await this.processEvent(stored.event, () =>
        this.dispatch(provider.id, event),
      )
      processed += 1
    }
    return { duplicate, ignored: false, processed }
  }

  /** Rail-neutral dispatch: the event's own `type` decides the flow. */
  private async dispatch(providerId: string, event: PaymentEvent) {
    switch (event.type) {
      case 'deposit': {
        await (event.asset
          ? this.cryptoDeposit.handleDepositEvent(providerId, event)
          : this.fiatDeposit.handleDepositEvent(providerId, event))
        return
      }
      case 'withdrawal': {
        await (event.asset
          ? this.cryptoWithdrawal.handleWithdrawalEvent(providerId, event)
          : this.fiatPayout.handlePayoutEvent(providerId, event))
        return
      }
      case 'refund': {
        await handleRefundEvent(this.db, this.redis, providerId, event)
        return
      }
      default: {
        throw new Error('Unsupported payment event')
      }
    }
  }

  private async provider(providerCode: string) {
    const provider = await this.db.query.paymentProvider.findFirst({
      where: eq(schema.paymentProvider.code, providerCode),
    })
    if (!provider) {
      throw notFound('Payment provider not found')
    }
    return provider
  }

  /**
   * Runs the provider-specific side effect for a claimed event.
   *
   * The claim token acquired in `storeEvent` is re-checked on every completion
   * write: if a stale worker was replaced while it was dispatching, its late
   * write is a no-op and the event stays owned by the worker that took over.
   */
  private async processEvent(
    stored: typeof schema.paymentWebhookEvent.$inferSelect,
    handle: () => Promise<void>,
  ) {
    const claimToken = stored.claimToken
    if (!claimToken) {
      throw new Error('Payment webhook event was not claimed')
    }
    try {
      await handle()
      await this.db
        .update(schema.paymentWebhookEvent)
        .set({
          claimToken: null,
          processedAt: new Date(),
          processingError: null,
          processingStatus: 'processed',
        })
        .where(
          and(
            eq(schema.paymentWebhookEvent.id, stored.id),
            eq(schema.paymentWebhookEvent.claimToken, claimToken),
            inArray(
              schema.paymentWebhookEvent.processingStatus,
              transitionSources('webhookEvent', 'processed'),
            ),
          ),
        )
    } catch (error) {
      // A worker that already lost its claim must not downgrade the event; the
      // current owner decides the final status.
      await this.db
        .update(schema.paymentWebhookEvent)
        .set({
          claimToken: null,
          processedAt: new Date(),
          processingError: errorMessage(error).slice(0, 500),
          processingStatus: 'failed',
        })
        .where(
          and(
            eq(schema.paymentWebhookEvent.id, stored.id),
            eq(schema.paymentWebhookEvent.claimToken, claimToken),
            inArray(
              schema.paymentWebhookEvent.processingStatus,
              transitionSources('webhookEvent', 'failed'),
            ),
          ),
        )
      throw error
    }
  }

  private async recordIgnored(
    providerId: string,
    payload: Record<string, unknown>,
  ) {
    const hash = payloadHash(payload)
    await this.db
      .insert(schema.paymentWebhookEvent)
      .values({
        dedupeKey: `deposit:ignored:${hash}`,
        eventType: 'deposit',
        id: randomUUID(),
        payload,
        payloadHash: hash,
        processedAt: new Date(),
        processingStatus: 'ignored',
        providerId,
        signatureValid: true,
      })
      .onConflictDoNothing({
        target: [
          schema.paymentWebhookEvent.providerId,
          schema.paymentWebhookEvent.dedupeKey,
        ],
      })
  }

  /**
   * Atomically claims an event row for this worker.
   *
   * Every write that can hand a row to a worker is a conditional UPDATE, so two
   * concurrent callbacks cannot both observe the same retryable state and both
   * dispatch the settlement. The first write sets a fresh claim token; the loser
   * matches zero rows and returns `null`, which the caller reports as a
   * duplicate.
   */
  private async storeEvent(
    providerId: string,
    event: StoredPaymentEvent,
  ): Promise<StoredEventClaim> {
    const hash = payloadHash(event.providerPayload)
    const claimToken = randomUUID()
    const [inserted] = await this.db
      .insert(schema.paymentWebhookEvent)
      .values({
        attemptCount: 1,
        claimToken,
        claimedAt: new Date(),
        dedupeKey: event.dedupeKey,
        eventType: event.eventType,
        id: randomUUID(),
        payload: event.providerPayload,
        payloadHash: hash,
        processingStatus: 'processing',
        providerEventId: event.providerEventId,
        providerId,
        signatureValid: true,
      })
      .onConflictDoNothing({
        target: [
          schema.paymentWebhookEvent.providerId,
          schema.paymentWebhookEvent.dedupeKey,
        ],
      })
      .returning()
    if (inserted) {
      return { event: inserted, kind: 'claimed' }
    }

    // Retryable predecessors: `received`/`failed` were never owned by a live
    // worker, and a `processing` row can be re-claimed only once its worker is
    // presumed dead. The predicate repeats the staleness check in SQL so the
    // claim is a single atomic statement.
    const [claimed] = await this.db
      .update(schema.paymentWebhookEvent)
      .set({
        attemptCount: sql`${schema.paymentWebhookEvent.attemptCount} + 1`,
        claimToken,
        claimedAt: new Date(),
        payload: event.providerPayload,
        payloadHash: hash,
        processedAt: null,
        processingError: null,
        processingStatus: 'processing',
        signatureValid: true,
      })
      .where(claimableEventPredicate(providerId, event.dedupeKey))
      .returning()
    if (claimed) {
      return { event: claimed, kind: 'claimed' }
    }

    const existing = await this.db.query.paymentWebhookEvent.findFirst({
      where: and(
        eq(schema.paymentWebhookEvent.providerId, providerId),
        eq(schema.paymentWebhookEvent.dedupeKey, event.dedupeKey),
      ),
    })
    if (!existing) {
      throw conflict('Payment event claim was lost')
    }
    const disposition = existingWebhookEventDisposition(
      existing.processingStatus,
      existing.attemptCount,
    )
    if (disposition === 'duplicate') {
      return { event: existing, kind: 'duplicate' }
    }
    if (disposition === 'exhausted') {
      throw serviceUnavailable('Payment event retry budget is exhausted')
    }
    if (disposition === 'retryable') {
      throw conflict('Payment event claim was lost')
    }
    throw conflict('Payment event is still processing')
  }
}
