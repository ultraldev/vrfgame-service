/**
 * Payment provider ports.
 *
 * A *rail* is how money physically moves: `crypto` broadcasts a transaction on a
 * chain, `fiat` moves it through a bank. A rail is fixed for a provider — nothing
 * here is hybrid — but a rail can have any number of providers, and that is the
 * dimension this file exists for.
 *
 * Before this port existed every service imported one concrete adapter
 * (`KuCoinPayAdapter`, `ZeffraAdapter`) and called it as a singleton, so the
 * second provider on a rail could not be expressed at all. Services now depend on
 * these interfaces and resolve the adapter per order.
 *
 * Provider-native event shapes never cross this boundary: adapters translate them
 * into `PaymentEvent`, whose amounts are `bigint` minor units and whose statuses
 * are rail-neutral.
 */

export const PAYMENT_RAILS = ['crypto', 'fiat'] as const
export type PaymentRail = (typeof PAYMENT_RAILS)[number]

/**
 * Rail-neutral event status. Adapters map their provider status onto this; each
 * rail's order flow then maps it onto its own database status.
 */
export const PAYMENT_EVENT_STATUSES = [
  'pending',
  'processing',
  'await_user',
  'succeeded',
  'failed',
] as const
export type PaymentEventStatus = (typeof PAYMENT_EVENT_STATUSES)[number]

/**
 * On-chain identity of a crypto payment. Always absent for fiat, where the
 * provider identifies an order by its own order number only.
 */
export interface PaymentAsset {
  chain: string
  symbol: string
}

interface PaymentEventBase {
  /** Amount in minor units, normalised by the adapter from the provider payload. */
  amount?: bigint
  currency?: string
  failureReason?: string
  /** Our own order id, echoed back by the provider. Always present. */
  merchantOrderNo: string
  /** Provider-native body, kept for audit and debugging. */
  providerPayload: Record<string, unknown>
  status: PaymentEventStatus
}

export interface DepositEvent extends PaymentEventBase {
  asset?: PaymentAsset
  /** Crypto deposit address, when the provider reports one. */
  destination?: string
  providerOrderId?: string
  providerTxId?: string
  txHash?: string
  type: 'deposit'
}

export interface WithdrawalEvent extends PaymentEventBase {
  asset?: PaymentAsset
  destination?: string
  providerBatchId?: string
  providerFee?: bigint
  providerOrderId?: string
  status: 'processing' | 'await_user' | 'succeeded' | 'failed'
  txHash?: string
  type: 'withdrawal'
}

export interface RefundEvent extends PaymentEventBase {
  providerOrderId: string
  status: 'pending' | 'succeeded' | 'failed'
  type: 'refund'
}

export type PaymentEvent = DepositEvent | WithdrawalEvent | RefundEvent

export interface ParsedWebhook {
  /** Empty when the callback carried no payment event we act on. */
  events: PaymentEvent[]
  /** Raw provider body, stored for audit even when `events` is empty. */
  payload: Record<string, unknown>
}

/** Where the user must go to complete a deposit. */
export interface DepositTicket {
  /**
   * Address the payer must send funds to. Crypto rails always have one; fiat
   * rails redirect the user instead and leave it `null`.
   *
   * This field used to be missing, and the crypto deposit flow reached into
   * `providerPayload.address` with an `as` cast to read it. The cast silenced
   * the compiler while the property did not exist at runtime, so every crypto
   * deposit row was stored with a NULL address — which is the fallback the
   * reconciler matches provider callbacks on.
   */
  address: string | null
  expiresAt: Date | null
  providerOrderId: string
  providerPayload: Record<string, unknown>
  /** Wallet app link or provider payment page, when the rail needs a redirect. */
  redirectUrl: string | null
}

export interface WithdrawalQuote {
  platformFee: bigint
  providerFee: bigint
  receiveAmount: bigint
}

export interface PaymentProviderBase {
  readonly code: string
  readonly rail: PaymentRail
  isConfigured: () => boolean
  /** Pure authenticity check: signature over the raw body. */
  verifyWebhook: (
    raw: Buffer,
    headers: Record<string, string | undefined>,
  ) => boolean
  /** Assumes `verifyWebhook` succeeded; throws on an unparseable body. */
  parseWebhook: (raw: Buffer) => ParsedWebhook
}

/** Provider errors carry the retry semantics the order flow needs. */
export const PAYMENT_FAILURE_CLASSES = [
  'rejected',
  'retry_later',
  'unknown',
] as const
export type PaymentFailureClass = (typeof PAYMENT_FAILURE_CLASSES)[number]

function isFailureClass(value: unknown): value is PaymentFailureClass {
  return PAYMENT_FAILURE_CLASSES.some((failureClass) => failureClass === value)
}

/**
 * Reads the retry semantics a provider error advertises. The value crosses the
 * port boundary, so it is narrowed by a type predicate rather than asserted.
 */
export function failureClassOf(error: unknown): PaymentFailureClass {
  if (error && typeof error === 'object' && 'failureClass' in error) {
    const { failureClass } = error
    if (isFailureClass(failureClass)) {
      return failureClass
    }
  }
  return 'unknown'
}
