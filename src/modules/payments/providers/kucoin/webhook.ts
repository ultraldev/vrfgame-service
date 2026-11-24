import { errorMessage } from '@/lib/errors'
import { parseAmount } from '@/lib/money'
import { isRecord } from '@/lib/object'
import type { CryptoWithdrawalRequest } from '@/modules/payments/crypto/port'
import { paymentError } from '@/modules/payments/http'
import type { DepositEvent, WithdrawalEvent } from '@/modules/payments/port'

import type { KuCoinPayConfig, KuCoinPayOnchainOrder } from './client'
import { KuCoinPayRequestError } from './errors'
import { KuCoinPayoutError } from './payout-error'
import { arrayOfRecords, stringField } from './util'

const OFFCHAIN_PAYMENT_FIELDS = [
  'apiKey',
  'errorReason',
  'orderAmount',
  'orderCurrency',
  'payOrderId',
  'payTime',
  'reference',
  'refundCurrency',
  'requestId',
  'status',
  'subMerchantId',
  'timestamp',
] as const

const ONCHAIN_PAYMENT_FIELDS = [
  'apiKey',
  'assetUniqueId',
  'chain',
  'currency',
  'paymentAmount',
  'paymentCurrency',
  'paymentOrderType',
  'paymentStatus',
  'payOrderId',
  'requestId',
  'status',
  'subMerchantId',
  'timestamp',
] as const

const TRON_ADDRESS_PATTERN = /^T[a-zA-Z0-9]{33}$/u
export const USDT_DECIMALS = 6
export const ASSET_DECIMALS = USDT_DECIMALS

const PAYOUT_FIELDS = [
  'apiKey',
  'batchNo',
  'chain',
  'currency',
  'payoutType',
  'processingFee',
  'requestId',
  'status',
  'totalAmount',
  'totalCount',
  'totalPaidAmount',
  'totalPayoutFee',
  'timestamp',
] as const

export type KuCoinWebhookEventType =
  | 'offchain_payment'
  | 'onchain_payment'
  | 'payout'

/**
 * Raw event shapes produced by the KuCoin parsers. They keep provider-native
 * string amounts and are converted to the rail-neutral `PaymentEvent` before
 * leaving the adapter; nothing outside this file depends on them.
 */
export interface RawKuCoinDepositEvent {
  address?: string
  amount?: string
  chain: string
  failureReason?: string
  providerOrderId?: string
  providerPayload: Record<string, unknown>
  providerTxId?: string
  requestId?: string
  status: 'failed' | 'processing' | 'succeeded'
  symbol: string
  txHash?: string
  type: 'deposit'
}

export interface RawKuCoinWithdrawalEvent {
  address?: string
  amount?: string
  chain: string
  failureReason?: string
  providerBatchId?: string
  providerFee?: string
  providerPayload: Record<string, unknown>
  requestId?: string
  status: 'failed' | 'pending_approval' | 'processing' | 'succeeded'
  symbol: string
  txHash?: string
  type: 'withdrawal'
}

export interface KuCoinCreateDepositInput {
  amount: bigint
  chain: string
  currency: string
  decimals: number
  requestId: string
  symbol: string
}

export interface KuCoinCreateDepositResult {
  address: string
  appPayUrl?: string
  expiresAt: Date
  providerOrderId: string
  providerPayload: Record<string, unknown>
}

export interface KuCoinQueryDepositInput {
  address: string
  createdAt: Date
  currency: string
  requestId: string
}

export interface KuCoinWithdrawalFeeInput {
  amount: bigint
  chain: string
  currency: string
  decimals: number
  platformFeeFixed?: bigint
  symbol: string
}

export interface KuCoinWithdrawalFeeResult {
  fee: bigint
  platformFee: bigint
  receiveAmount: bigint
}

export interface KuCoinSubmitWithdrawalInput {
  amount: bigint
  chain: string
  currency: string
  decimals: number
  platformFeeFixed?: bigint
  requestId: string
  symbol: string
  toAddress: string
}

export interface KuCoinSubmitWithdrawalResult {
  externalRefId: string
  fee: bigint
  platformFee: bigint
  status: 'processing'
}

export function isConfigured(config: KuCoinPayConfig) {
  return Boolean(
    config.apiKey?.trim() &&
    config.platformPublicKey?.trim() &&
    config.privateKey?.trim() &&
    config.subMerchantId?.trim(),
  )
}

export function parsePayload(rawBody: Buffer) {
  const value: unknown = JSON.parse(rawBody.toString('utf-8'))
  if (!isRecord(value)) {
    throw paymentError('Invalid KuCoin Pay callback body', 400)
  }
  return value
}

export function detectWebhookEventType(
  payload: Record<string, unknown>,
): KuCoinWebhookEventType | null {
  const orderType = stringField(payload, ['orderType']).toUpperCase()
  if (orderType === 'PAYOUT') {
    return 'payout'
  }
  if (orderType === 'ONCHAIN_PAYMENT') {
    return 'onchain_payment'
  }
  if (orderType === 'TRADE') {
    return 'offchain_payment'
  }
  if (payload.withdrawDetailDtoList || payload.batchNo) {
    return 'payout'
  }
  if (payload.paymentOrderType || payload.paymentStatus) {
    return 'onchain_payment'
  }
  if (payload.orderAmount && payload.payOrderId) {
    return 'offchain_payment'
  }
  return null
}

export function signatureFieldsForEvent(eventType: KuCoinWebhookEventType) {
  switch (eventType) {
    case 'offchain_payment': {
      return OFFCHAIN_PAYMENT_FIELDS
    }
    case 'onchain_payment': {
      return ONCHAIN_PAYMENT_FIELDS
    }
    case 'payout': {
      return PAYOUT_FIELDS
    }
    default: {
      throw paymentError('Unsupported KuCoin Pay callback type', 400)
    }
  }
}

export function toCanonicalChain(chain: string) {
  const normalized = chain.trim().toUpperCase()
  return normalized === 'TRX' || normalized === 'TRON' ? 'TRON' : normalized
}

export function toKuCoinChain(chain: string) {
  return toCanonicalChain(chain) === 'TRON' ? 'trx' : null
}

export function onchainStatus(payload: Record<string, unknown>) {
  const status = stringField(payload, ['status']).toUpperCase()
  const paymentStatus = stringField(payload, ['paymentStatus']).toUpperCase()
  if (
    (status === 'USER_PAY_COMPLETED' || status === 'SUCCEEDED') &&
    (paymentStatus === 'FULL_PAYMENT' || paymentStatus === 'OVER_PAYMENT')
  ) {
    return 'succeeded' as const
  }
  if (status === 'USER_PAY_COMPLETED' && paymentStatus === 'PART_PAYMENT') {
    return 'processing' as const
  }
  if (
    status === 'FAILED' ||
    status === 'RISK_REJECT' ||
    status === 'EXPIRED' ||
    paymentStatus === 'WRONG_PAYMENT'
  ) {
    return 'failed' as const
  }
  return null
}

export function parseOnchainPayment(
  payload: Record<string, unknown>,
): RawKuCoinDepositEvent[] {
  const symbol = stringField(payload, [
    'paymentCurrency',
    'currency',
  ]).toUpperCase()
  const chain = toCanonicalChain(stringField(payload, ['chain']))
  if (chain !== 'TRON' || symbol !== 'USDT') {
    return []
  }
  const status = onchainStatus(payload)
  if (!status) {
    return []
  }
  const amount = stringField(payload, ['paymentAmount'])
  const address = stringField(payload, ['address'])
  const requestId = stringField(payload, ['requestId'])
  const providerOrderId = stringField(payload, ['payOrderId'])
  const providerTxId = stringField(payload, [
    'assetUniqueId',
    'txId',
    'payOrderId',
  ])
  if (status === 'succeeded' && (!amount || !address || !providerTxId)) {
    throw paymentError(
      'KuCoin Pay deposit callback is missing amount, address, or transaction ID',
      400,
    )
  }

  return [
    {
      address: amount && address ? address : undefined,
      amount: amount || undefined,
      chain,
      failureReason:
        status === 'failed'
          ? stringField(payload, ['errorReason', 'status']).slice(0, 500)
          : undefined,
      providerOrderId: providerOrderId || undefined,
      providerPayload: payload,
      providerTxId: providerTxId || undefined,
      requestId: requestId || undefined,
      status,
      symbol,
      txHash: stringField(payload, ['txId']) || undefined,
      type: 'deposit',
    },
  ]
}

export function parseQueriedOnchainOrder(
  order: KuCoinPayOnchainOrder,
  requestId: string,
) {
  return parseOnchainPayment({
    ...order,
    chain: order.paymentChain ?? order.chain,
    requestId: order.requestId ?? requestId,
  })
}

export function payoutStatus(
  detail: Record<string, unknown>,
  batchStatus?: string,
): RawKuCoinWithdrawalEvent['status'] {
  const detailStatus = stringField(detail, ['status']).toUpperCase()
  const rootStatus = (batchStatus ?? '').toUpperCase()
  if (detailStatus === 'SUCCEEDED') {
    return 'succeeded'
  }
  if (detailStatus === 'FAILED' || rootStatus === 'FAILED') {
    return 'failed'
  }
  if (
    detailStatus === 'PENDING_APPROVAL' ||
    rootStatus === 'PENDING_APPROVAL'
  ) {
    return 'pending_approval'
  }
  return 'processing'
}

export function parsePayout(
  payload: Record<string, unknown>,
): RawKuCoinWithdrawalEvent[] {
  const chain = toCanonicalChain(stringField(payload, ['chain']))
  const symbol = stringField(payload, ['currency']).toUpperCase()
  const batchNo = stringField(payload, ['batchNo'])
  const details = arrayOfRecords(payload, ['withdrawDetailDtoList']) ?? []
  if (chain !== 'TRON' || symbol !== 'USDT') {
    return []
  }

  return details.flatMap((detail) => {
    const requestId = stringField(detail, ['detailId'])
    const address = stringField(detail, ['receiverAddress'])
    const amount = stringField(detail, ['amount'])
    if (!requestId || !address || !amount) {
      return []
    }
    const status = payoutStatus(detail, stringField(payload, ['status']))
    return [
      {
        address,
        amount,
        chain,
        failureReason:
          status === 'failed'
            ? stringField(detail, ['remark', 'failureReason']) ||
              'KuCoin Pay payout failed'
            : undefined,
        providerBatchId: batchNo || undefined,
        providerFee:
          stringField(detail, ['payoutFee']) ||
          stringField(payload, ['processingFee']) ||
          undefined,
        providerPayload: { detail, payload },
        requestId,
        status,
        symbol,
        txHash: stringField(detail, ['txHash', 'transactionHash']) || undefined,
        type: 'withdrawal' as const,
      },
    ]
  })
}

export function isValidPayoutAddress(chain: string, address: string) {
  return (
    toCanonicalChain(chain) === 'TRON' && TRON_ADDRESS_PATTERN.test(address)
  )
}

export function mapPayoutError(error: unknown) {
  if (error instanceof KuCoinPayoutError) {
    return error
  }
  if (error instanceof KuCoinPayRequestError) {
    if (error.failureClass === 'throttled') {
      return new KuCoinPayoutError(error.message, 'retry_later')
    }
    if (error.failureClass === 'rejected') {
      return new KuCoinPayoutError(
        error.message,
        error.code === '480014' ||
          /insufficient|not enough|balance too low/iu.test(error.message)
          ? 'retry_later'
          : 'rejected',
      )
    }
    return new KuCoinPayoutError(error.message, 'unknown')
  }
  return new KuCoinPayoutError(errorMessage(error), 'unknown')
}

export function mapCreateError(error: unknown) {
  if (error instanceof KuCoinPayRequestError) {
    if (error.failureClass === 'rejected') {
      return paymentError(error.message, 400)
    }
    if (error.failureClass === 'throttled') {
      return paymentError('KuCoin Pay is rate limited', 503)
    }
    return paymentError('KuCoin Pay is temporarily unavailable', 503)
  }
  return error
}

/**
 * Every KuCoin event must echo our `requestId`; without it the order cannot be
 * correlated and silently crediting "some" deposit would be worse than failing.
 */
export function requireRequestId(raw: {
  requestId?: string
  providerOrderId?: string
}): string {
  const requestId = raw.requestId ?? raw.providerOrderId
  if (!requestId) {
    throw paymentError(
      'KuCoin Pay callback is missing the request identifier',
      400,
    )
  }
  return requestId
}

export function toDepositEvent(raw: RawKuCoinDepositEvent): DepositEvent {
  return {
    amount: raw.amount ? parseAmount(raw.amount, USDT_DECIMALS) : undefined,
    asset: { chain: raw.chain, symbol: raw.symbol },
    destination: raw.address,
    failureReason: raw.failureReason,
    merchantOrderNo: requireRequestId(raw),
    providerOrderId: raw.providerOrderId,
    providerPayload: raw.providerPayload,
    providerTxId: raw.providerTxId,
    status: raw.status,
    txHash: raw.txHash,
    type: 'deposit',
  }
}

export function feeInput(
  input: CryptoWithdrawalRequest,
): KuCoinWithdrawalFeeInput {
  return {
    amount: input.amount,
    chain: input.asset.chain,
    currency: input.currency,
    decimals: input.decimals,
    platformFeeFixed: input.platformFee,
    symbol: input.asset.symbol,
  }
}

export function toWithdrawalEvent(
  raw: RawKuCoinWithdrawalEvent,
): WithdrawalEvent {
  return {
    amount: raw.amount ? parseAmount(raw.amount, USDT_DECIMALS) : undefined,
    asset: { chain: raw.chain, symbol: raw.symbol },
    destination: raw.address,
    failureReason: raw.failureReason,
    merchantOrderNo: requireRequestId(raw),
    providerBatchId: raw.providerBatchId,
    providerFee: raw.providerFee
      ? parseAmount(raw.providerFee, USDT_DECIMALS)
      : undefined,
    providerPayload: raw.providerPayload,
    status: raw.status === 'pending_approval' ? 'await_user' : raw.status,
    txHash: raw.txHash,
    type: 'withdrawal',
  }
}
