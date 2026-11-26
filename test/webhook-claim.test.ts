import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { transitionSources } from '@/modules/payments/state'
import {
  claimableEventPredicate,
  existingWebhookEventDisposition,
} from '@/modules/payments/webhook'

/**
 * The claim is a single conditional UPDATE. If a clause disappears the two
 * concurrent-callback race silently returns: two workers both consider the same
 * row claimable and both dispatch a settlement.
 */
function claimSql() {
  const predicate = claimableEventPredicate('provider-1', 'deposit:ref-1', 0)
  return new PgDialect().sqlToQuery(predicate).sql
}

describe('payment webhook claim predicate', () => {
  const retryable = transitionSources('webhookEvent', 'processing')

  it('retries only events no live worker owns', () => {
    expect([...retryable].toSorted()).toStrictEqual(['failed', 'received'])
    for (const terminal of ['processed', 'ignored']) {
      expect(retryable).not.toContain(terminal)
    }
  })

  it('requires the provider, the dedupe key, and a retryable or stale state', () => {
    const sql = claimSql()

    for (const clause of [
      '"payment_webhook_event"."provider_id" = ',
      '"payment_webhook_event"."dedupe_key" = ',
      '"payment_webhook_event"."processing_status" in ',
      '"payment_webhook_event"."processing_status" = ',
      '"payment_webhook_event"."claimed_at" < ',
      '"payment_webhook_event"."attempt_count" < ',
    ]) {
      expect(sql).toContain(clause)
    }
  })

  it('does not acknowledge in-flight or exhausted events as duplicates', () => {
    expect(existingWebhookEventDisposition('processing', 1)).toBe('in_progress')
    expect(existingWebhookEventDisposition('failed', 10)).toBe('exhausted')
    expect(existingWebhookEventDisposition('failed', 1)).toBe('retryable')
    expect(existingWebhookEventDisposition('processed', 1)).toBe('duplicate')
    expect(existingWebhookEventDisposition('ignored', 1)).toBe('duplicate')
  })
})
