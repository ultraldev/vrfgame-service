import type {
  DepositEvent,
  DepositTicket,
  PaymentAsset,
  PaymentProviderBase,
  WithdrawalEvent,
  WithdrawalQuote,
} from '../port'

export interface CryptoDepositRequest {
  amount: bigint
  asset: PaymentAsset
  currency: string
  decimals: number
  /** Our order id, used as the provider-side idempotency anchor. */
  requestId: string
}

export interface CryptoDepositQuery {
  address: string
  createdAt: Date
  currency: string
  requestId: string
}

export interface CryptoWithdrawalRequest {
  amount: bigint
  asset: PaymentAsset
  currency: string
  decimals: number
  destination: string
  /** Platform fee the caller already reserved; adapters fold it into the quote. */
  platformFee?: bigint
  requestId: string
}

export interface CryptoWithdrawalSubmission {
  externalRefId: string
  providerFee: bigint
  status: 'processing'
}

/**
 * The crypto rail: providers that broadcast on-chain transactions. `asset`
 * identifies the chain and token, which is what distinguishes one crypto route
 * from another even within a single provider.
 */
export interface CryptoProvider extends PaymentProviderBase {
  readonly rail: 'crypto'
  createDeposit: (input: CryptoDepositRequest) => Promise<DepositTicket>
  queryDeposit: (input: CryptoDepositQuery) => Promise<DepositEvent | null>
  quoteWithdrawal: (input: CryptoWithdrawalRequest) => Promise<WithdrawalQuote>
  submitWithdrawal: (
    input: CryptoWithdrawalRequest,
  ) => Promise<CryptoWithdrawalSubmission>
  queryWithdrawal: (
    requestId: string,
    externalRefId?: string,
  ) => Promise<WithdrawalEvent | null>
  /** Whether `destination` is a syntactically valid payout address on `chain`. */
  isValidAddress: (chain: string, destination: string) => boolean
  /** Decimal places the provider's own API expects for `currency`. */
  assetDecimals: (currency: string) => number
}
