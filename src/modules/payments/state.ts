/**
 * Payment order state machines.
 *
 * These transitions used to be implicit: every writer just assigned the status
 * it wanted, so a late or duplicated provider callback could move an order
 * backwards. Every transition in the payment modules goes through the tables
 * below, and the database writes repeat the guard when two writers race.
 */

export const CRYPTO_DEPOSIT_STATUSES = [
  'creating',
  'pending',
  'processing',
  'succeeded',
  'failed',
  'expired',
] as const
export type CryptoDepositStatus = (typeof CRYPTO_DEPOSIT_STATUSES)[number]

export const CRYPTO_WITHDRAWAL_STATUSES = [
  'pending_review',
  'queued',
  'submitting',
  'submit_unconfirmed',
  'processing',
  'pending_approval',
  'succeeded',
  'failed',
  'cancelled',
] as const
export type CryptoWithdrawalStatus = (typeof CRYPTO_WITHDRAWAL_STATUSES)[number]

export const FIAT_ORDER_STATUSES = [
  'creating',
  'pending',
  'pending_review',
  'queued',
  'submitting',
  'submit_unconfirmed',
  'processing',
  'pending_approval',
  'succeeded',
  'failed',
  'expired',
  'cancelled',
] as const
export type FiatOrderStatus = (typeof FIAT_ORDER_STATUSES)[number]

export const WEBHOOK_EVENT_STATUSES = [
  'received',
  'processing',
  'processed',
  'ignored',
  'failed',
] as const
export type WebhookEventStatus = (typeof WEBHOOK_EVENT_STATUSES)[number]

const WEBHOOK_EVENT_TRANSITIONS: Record<
  WebhookEventStatus,
  readonly WebhookEventStatus[]
> = {
  failed: ['processing'],
  ignored: [],
  processed: [],
  processing: ['processed', 'ignored', 'failed'],
  received: ['processing', 'processed', 'ignored', 'failed'],
}

const CRYPTO_DEPOSIT_TRANSITIONS: Record<
  CryptoDepositStatus,
  readonly CryptoDepositStatus[]
> = {
  creating: ['pending', 'processing', 'failed', 'expired'],
  expired: ['processing', 'succeeded'],
  failed: [],
  pending: ['processing', 'succeeded', 'failed', 'expired'],
  // Repeated `processing` callbacks are expected; the webhook itself is
  // deduplicated, but a replayed event still refreshes the stored payload.
  processing: ['processing', 'succeeded', 'failed'],
  succeeded: [],
}

const CRYPTO_WITHDRAWAL_TRANSITIONS: Record<
  CryptoWithdrawalStatus,
  readonly CryptoWithdrawalStatus[]
> = {
  cancelled: [],
  failed: [],
  pending_approval: ['processing', 'succeeded', 'failed', 'submit_unconfirmed'],
  pending_review: ['queued', 'failed', 'cancelled'],
  processing: [
    'succeeded',
    'failed',
    'pending_approval',
    'submit_unconfirmed',
    'processing',
  ],
  queued: ['submitting', 'cancelled', 'failed'],
  submit_unconfirmed: ['processing', 'succeeded', 'failed', 'queued'],
  submitting: [
    'processing',
    'pending_approval',
    'submit_unconfirmed',
    'queued',
  ],
  succeeded: [],
}

const FIAT_ORDER_TRANSITIONS: Record<
  FiatOrderStatus,
  readonly FiatOrderStatus[]
> = {
  cancelled: [],
  creating: ['pending', 'submit_unconfirmed', 'failed'],
  expired: [],
  failed: [],
  pending: ['processing', 'succeeded', 'failed', 'expired', 'cancelled'],
  pending_approval: ['processing', 'succeeded', 'failed'],
  pending_review: ['queued', 'failed', 'cancelled'],
  processing: [
    'processing',
    'succeeded',
    'failed',
    'pending_approval',
    'submit_unconfirmed',
  ],
  queued: ['submitting', 'failed', 'cancelled'],
  submit_unconfirmed: ['processing', 'succeeded', 'failed', 'queued'],
  submitting: [
    'processing',
    'pending_approval',
    'submit_unconfirmed',
    'queued',
  ],
  succeeded: [],
}

const transitionTables = {
  cryptoDeposit: CRYPTO_DEPOSIT_TRANSITIONS,
  cryptoWithdrawal: CRYPTO_WITHDRAWAL_TRANSITIONS,
  fiatOrder: FIAT_ORDER_TRANSITIONS,
  webhookEvent: WEBHOOK_EVENT_TRANSITIONS,
} as const

export type PaymentOrderKind = keyof typeof transitionTables

/** Widened view of a transition table; entries are looked up by status string. */
function targetsOf(
  kind: PaymentOrderKind,
  from: string,
): readonly string[] | undefined {
  const table: Record<string, readonly string[] | undefined> =
    transitionTables[kind]
  return table[from]
}

export function canTransition(
  kind: PaymentOrderKind,
  from: string,
  to: string,
) {
  const allowed = targetsOf(kind, from)
  if (!allowed) {
    return false
  }
  return allowed.includes(to)
}

/**
 * Every status that is allowed to move into `to`. Callers repeat this list in
 * the `WHERE` clause so a concurrent writer cannot apply a transition the state
 * machine forbids.
 */
export function transitionSources(kind: PaymentOrderKind, to: string) {
  const table: Record<string, readonly string[] | undefined> =
    transitionTables[kind]
  const sources = Object.entries(table)
    .filter(([, targets]) => targets?.includes(to))
    .map(([from]) => from)
  return sources
}

export function isTerminalPaymentStatus(status: string) {
  return (
    status === 'succeeded' ||
    status === 'failed' ||
    status === 'cancelled' ||
    status === 'expired'
  )
}

/**
 * Throws when a transition is not part of the state machine. Used by services
 * before writing so a bad caller fails loudly instead of corrupting an order.
 */
export function assertTransition(
  kind: PaymentOrderKind,
  from: string,
  to: string,
) {
  if (from === to) {
    return
  }
  if (canTransition(kind, from, to)) {
    return
  }
  throw new Error(`Illegal ${kind} transition: ${from} -> ${to}`)
}
