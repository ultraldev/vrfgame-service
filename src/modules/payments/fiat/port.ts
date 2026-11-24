import type { DepositTicket, PaymentProviderBase } from '../port'

/**
 * Rail-neutral payload types.
 *
 * These used to be `ZeffraBilling` / `ZeffraDevice` / `ZeffraRecipient`, imported
 * straight from the provider package into the service. A second fiat provider
 * would have had to accept Zeffra's field names, or the service would have had
 * to branch per provider. The shapes below are what the fiat rail actually
 * needs; adapters map them onto their own request format.
 */
export interface FiatBilling {
  address1?: string
  address2?: string
  city?: string
  country?: string
  email?: string
  firstName?: string
  lastName?: string
  phone?: string
  postalCode?: string
  state?: string
}

export interface FiatDevice {
  browser?: string
  cardInputMethod?: 'typed' | 'pasted'
  clientIp: string
  cookie?: string
  language?: string
  os?: string
  screenResolution?: string
  timezone?: string
}

export interface FiatRecipient {
  address: string
  birthday?: string
  city: string
  country: string
  email: string
  firstName: string
  lastName: string
  phone: string
  postalCode: string
  state: string
}

export interface FiatDepositRequest {
  amount: bigint
  billing?: FiatBilling
  currency: string
  device: FiatDevice
  merchantOrderNo: string
  providerPaymentCode: string
  userId: string
  userRegisteredAt: number
}

export interface FiatPayoutRequest {
  amount: bigint
  bankCode?: string
  currency: string
  ext1?: string
  ext2?: string
  ext3?: string
  merchantOrderNo: string
  providerPaymentCode: string
  receiveAccount: string
  receiveAccountExpireAt?: string
  recipient: FiatRecipient
  userId: string
}

export interface FiatOrderFound {
  failureReason?: string
  found: true
  providerOrderId?: string
  providerPayload?: Record<string, unknown>
  status: 'pending' | 'processing' | 'await_user' | 'succeeded' | 'failed'
}

export interface FiatOrderMissing {
  failureReason?: string
  found: false
  reason: 'not_found' | 'retryable_error'
}

/** Provider-neutral view of a queried fiat order. */
export type FiatOrderQuery = FiatOrderFound | FiatOrderMissing

export interface FiatPayoutFound extends FiatOrderFound {
  /** Page the user must complete when the provider requires a confirmation. */
  confirmUrl?: string
  needUserConfirm?: boolean
}

export type FiatPayoutQuery = FiatPayoutFound | FiatOrderMissing

export interface FiatPayoutAcknowledgement {
  confirmUrl: string | null
  needUserConfirm: boolean
  providerOrderId: string
  providerPayload: Record<string, unknown>
}

/**
 * The fiat rail: providers that move money through bank rails. Amounts are in
 * the currency's minor units; every current fiat currency uses two decimals.
 *
 * Refunds arrive as webhook events only, so there is nothing to poll for them —
 * they come through `parseWebhook` like any other event.
 */
export interface FiatProvider extends PaymentProviderBase {
  readonly rail: 'fiat'
  /** Decimal places the provider's own API expects for fiat amounts. */
  readonly orderDecimals: number
  createDeposit: (input: FiatDepositRequest) => Promise<DepositTicket>
  queryDeposit: (merchantOrderNo: string) => Promise<FiatOrderQuery>
  createPayout: (input: FiatPayoutRequest) => Promise<FiatPayoutAcknowledgement>
  queryPayout: (merchantOrderNo: string) => Promise<FiatPayoutQuery>
}
