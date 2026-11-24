import type {
  FiatBilling,
  FiatDevice,
  FiatRecipient,
} from '@/modules/payments/fiat/port'

export interface ZeffraConfig {
  apiBaseUrl: string
  authReturnUrl?: string
  enable3ds: boolean
  merchantCode?: string
  notifyUrl?: string
  privateKey?: string
  publicKey?: string
  website?: string
}

export type ZeffraBilling = FiatBilling
export type ZeffraDevice = FiatDevice
export type ZeffraRecipient = FiatRecipient

export interface ZeffraDepositInput {
  amount: bigint
  authReturnUrl: string
  billing: ZeffraBilling
  currency: string
  device: ZeffraDevice
  merchantOrderNo: string
  notifyUrl: string
  providerPaymentCode: string
  userId: string
  userRegisteredAt: number
}

export interface ZeffraDepositResult {
  authUrl?: string
  needAuth: boolean
  providerOrderNo: string
}

export interface ZeffraPayoutInput {
  amount: bigint
  bankCode?: string
  currency: string
  ext1?: string
  ext2?: string
  ext3?: string
  merchantOrderNo: string
  notifyUrl: string
  providerPaymentCode: string
  receiveAccount: string
  receiveAccountExpireAt?: string
  recipient: ZeffraRecipient
  userId: string
}

export interface ZeffraPayoutResult {
  confirmUrl?: string
  needUserConfirm: boolean
  providerOrderNo: string
}

export type ZeffraOrderStatus = 'pending' | 'succeeded' | 'failed'

interface ZeffraOrderFound {
  failReason?: string
  found: true
  providerOrderNo?: string
  providerPayload?: Record<string, unknown>
  status: ZeffraOrderStatus
}

interface ZeffraOrderMissing {
  failureReason?: string
  found: false
  reason: 'not_found' | 'retryable_error'
}

export type ZeffraDepositQuery = ZeffraOrderFound | ZeffraOrderMissing

export interface ZeffraPayoutFound extends ZeffraOrderFound {
  confirmUrl?: string
  needUserConfirm?: boolean
}

export type ZeffraPayoutQuery = ZeffraPayoutFound | ZeffraOrderMissing

export type ZeffraEventType = 'deposit' | 'payout' | 'refund'

export interface ZeffraEvent {
  /** Minor units (2 decimals), already parsed from the provider's decimal string. */
  amount: bigint
  currency?: string
  failReason?: string
  merchantOrderNo: string
  providerOrderNo: string
  providerPayload: Record<string, unknown>
  status: ZeffraOrderStatus
  type: ZeffraEventType
}
