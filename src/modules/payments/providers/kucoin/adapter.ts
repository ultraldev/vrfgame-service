import { parseAmount } from '@/lib/money'
import type {
  CryptoDepositQuery,
  CryptoDepositRequest,
  CryptoProvider,
  CryptoWithdrawalRequest,
  CryptoWithdrawalSubmission,
} from '@/modules/payments/crypto/port'
import { paymentError } from '@/modules/payments/http'
import type {
  DepositEvent,
  DepositTicket,
  ParsedWebhook,
  WithdrawalEvent,
  WithdrawalQuote,
} from '@/modules/payments/port'

import { KuCoinPayClient } from './client'
import type { KuCoinPayConfig } from './client'
import { KuCoinPayoutError } from './payout-error'
import { buildSignatureString, verifySignature } from './signature'
import {
  ASSET_DECIMALS,
  USDT_DECIMALS,
  detectWebhookEventType,
  feeInput,
  isConfigured,
  isValidPayoutAddress,
  mapCreateError,
  mapPayoutError,
  parseOnchainPayment,
  parsePayload,
  parsePayout,
  parseQueriedOnchainOrder,
  signatureFieldsForEvent,
  toDepositEvent,
  toKuCoinChain,
  toWithdrawalEvent,
} from './webhook'
import type {
  KuCoinCreateDepositInput,
  KuCoinCreateDepositResult,
  KuCoinQueryDepositInput,
  KuCoinSubmitWithdrawalInput,
  KuCoinSubmitWithdrawalResult,
  KuCoinWithdrawalFeeInput,
  KuCoinWithdrawalFeeResult,
  RawKuCoinDepositEvent,
  RawKuCoinWithdrawalEvent,
} from './webhook'

export class KuCoinPayAdapter implements CryptoProvider {
  readonly code = 'kucoinpay'
  readonly providerCode = 'kucoinpay'
  readonly rail = 'crypto' as const
  private readonly client: KuCoinPayClient
  private readonly config: KuCoinPayConfig

  constructor(config: KuCoinPayConfig) {
    this.config = config
    this.client = new KuCoinPayClient(config)
  }

  async createDeposit(input: CryptoDepositRequest): Promise<DepositTicket> {
    const result = await this.createDepositInternal({
      amount: input.amount,
      chain: input.asset.chain,
      currency: input.currency,
      decimals: input.decimals,
      requestId: input.requestId,
      symbol: input.asset.symbol,
    })
    return {
      address: result.address,
      expiresAt: result.expiresAt,
      providerOrderId: result.providerOrderId,
      providerPayload: result.providerPayload,
      redirectUrl: result.appPayUrl ?? null,
    }
  }

  async queryDeposit(input: CryptoDepositQuery): Promise<DepositEvent | null> {
    const raw = await this.queryDepositInternal({
      address: input.address,
      createdAt: input.createdAt,
      currency: input.currency,
      requestId: input.requestId,
    })
    return raw ? toDepositEvent(raw) : null
  }

  async quoteWithdrawal(
    input: CryptoWithdrawalRequest,
  ): Promise<WithdrawalQuote> {
    const quote = await this.loadWithdrawalFee(feeInput(input))
    return {
      platformFee: quote.platformFee,
      providerFee: quote.fee,
      receiveAmount: quote.receiveAmount,
    }
  }

  async submitWithdrawal(
    input: CryptoWithdrawalRequest,
  ): Promise<CryptoWithdrawalSubmission> {
    const result = await this.submitWithdrawalInternal({
      ...feeInput(input),
      requestId: input.requestId,
      toAddress: input.destination,
    })
    return {
      externalRefId: result.externalRefId,
      providerFee: result.fee,
      status: result.status,
    }
  }

  async queryWithdrawal(
    requestId: string,
    externalRefId?: string,
  ): Promise<WithdrawalEvent | null> {
    const raw = await this.queryWithdrawalInternal(requestId, externalRefId)
    return raw ? toWithdrawalEvent(raw) : null
  }

  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ): boolean {
    if (!this.isConfigured()) {
      throw paymentError('KuCoin Pay is not configured', 503)
    }
    const signature = headers['pay-api-sign']
    const timestamp = headers['pay-api-timestamp']
    const apiKey = this.config.apiKey ?? ''
    const publicKey = this.config.platformPublicKey ?? ''
    if (!signature || !timestamp || !apiKey || !publicKey) {
      throw paymentError('Missing KuCoin Pay signature headers', 400)
    }
    const payload = parsePayload(rawBody)
    const eventType = detectWebhookEventType(payload)
    if (!eventType) {
      throw paymentError('Unsupported KuCoin Pay callback type', 400)
    }
    const signingString = buildSignatureString({
      apiKey,
      fieldOrder: signatureFieldsForEvent(eventType),
      fields: payload,
      timestamp,
    })
    if (!verifySignature({ publicKey, signature, signingString })) {
      throw paymentError('Invalid KuCoin Pay callback signature', 400)
    }
    return true
  }

  parseWebhook(rawBody: Buffer): ParsedWebhook {
    if (!this.isConfigured()) {
      throw paymentError('KuCoin Pay is not configured', 503)
    }
    const payload = parsePayload(rawBody)
    const eventType = detectWebhookEventType(payload)
    if (!eventType) {
      throw paymentError('Unsupported KuCoin Pay callback type', 400)
    }
    if (eventType === 'onchain_payment') {
      return {
        events: parseOnchainPayment(payload).map(toDepositEvent),
        payload,
      }
    }
    if (eventType === 'payout') {
      return {
        events: parsePayout(payload).map(toWithdrawalEvent),
        payload,
      }
    }
    // Off-chain KuCoin payments are not a rail this platform settles on.
    return { events: [], payload }
  }

  isConfigured() {
    return isConfigured(this.config)
  }

  isValidAddress(chain: string, address: string) {
    // Checks the account is configured before validating the address: an
    // unconfigured adapter must not look like it can accept payouts.
    return this.isConfigured() && isValidPayoutAddress(chain, address)
  }

  assetDecimals(currency: string) {
    // Reads the adapter's own configuration: an unconfigured adapter supports
    // nothing, which keeps the decimal lookup consistent with isValidAddress.
    return this.isConfigured() && currency.trim().toUpperCase() === 'USDT'
      ? ASSET_DECIMALS
      : 0
  }

  private async createDepositInternal(
    input: KuCoinCreateDepositInput,
  ): Promise<KuCoinCreateDepositResult> {
    if (!this.isConfigured()) {
      throw paymentError('KuCoin Pay is not configured', 503)
    }
    const chain = toKuCoinChain(input.chain)
    const symbol = input.symbol.trim().toUpperCase()
    if (!chain || symbol !== 'USDT') {
      throw paymentError('KuCoin Pay currently supports TRC20 USDT only', 400)
    }

    try {
      const result = await this.client.createOnchainOrder({
        amount: input.amount,
        chain,
        currency: symbol,
        decimals: input.decimals,
        requestId: input.requestId,
      })
      return {
        address: result.address,
        appPayUrl: result.appPayUrl,
        expiresAt: new Date(result.expireTime),
        providerOrderId: result.payOrderId,
        providerPayload: {
          appPayUrl: result.appPayUrl,
          chain: result.chain,
          cryptoAmount: result.cryptoAmount,
          cryptoCurrency: result.cryptoCurrency,
          expireTime: result.expireTime,
          payOrderId: result.payOrderId,
          qrcodeUrl: result.qrcodeUrl,
          requestId: result.requestId,
        },
      }
    } catch (error) {
      throw mapCreateError(error)
    }
  }

  private async queryDepositInternal(
    input: KuCoinQueryDepositInput,
  ): Promise<RawKuCoinDepositEvent | null> {
    if (!this.isConfigured()) {
      throw paymentError('KuCoin Pay is not configured', 503)
    }
    const endTime = Date.now()
    const startTime = Math.max(
      input.createdAt.getTime() - 5 * 60 * 1000,
      endTime - 24 * 60 * 60 * 1000,
    )
    const orders = await this.client.queryOnchainOrders({
      address: input.address,
      currency: input.currency.toUpperCase(),
      endTime,
      requestId: input.requestId,
      startTime,
    })
    const order = orders.find(
      (candidate) => candidate.address === input.address,
    )
    if (!order) {
      return null
    }
    return parseQueriedOnchainOrder(order, input.requestId)[0] ?? null
  }
  private async loadWithdrawalFee(
    input: KuCoinWithdrawalFeeInput,
  ): Promise<KuCoinWithdrawalFeeResult> {
    if (!this.isConfigured()) {
      throw paymentError('KuCoin Pay is not configured', 503)
    }
    const chain = toKuCoinChain(input.chain)
    const symbol = input.symbol.trim().toUpperCase()
    if (!chain || symbol !== 'USDT' || input.decimals !== USDT_DECIMALS) {
      throw paymentError('KuCoin Pay currently supports TRC20 USDT only', 400)
    }
    if (input.amount <= 0n) {
      throw paymentError('Withdrawal amount must be positive', 400)
    }
    try {
      const quoted = await this.client.queryPayoutFee({
        amount: input.amount,
        chain,
        currency: symbol,
        decimals: input.decimals,
      })
      if (!quoted.withdrawFee) {
        throw paymentError('KuCoin Pay payout fee is unavailable', 503)
      }
      const fee = parseAmount(quoted.withdrawFee, input.decimals)
      const platformFee = input.platformFeeFixed ?? 0n
      if (fee + platformFee >= input.amount) {
        throw paymentError('Withdrawal amount must exceed the network fee', 400)
      }
      return {
        fee,
        platformFee,
        receiveAmount: input.amount - fee - platformFee,
      }
    } catch (error) {
      throw mapCreateError(error)
    }
  }

  private async submitWithdrawalInternal(
    input: KuCoinSubmitWithdrawalInput,
  ): Promise<KuCoinSubmitWithdrawalResult> {
    if (!this.isConfigured()) {
      throw new KuCoinPayoutError('KuCoin Pay is not configured', 'unknown')
    }
    const chain = toKuCoinChain(input.chain)
    const symbol = input.symbol.trim().toUpperCase()
    if (!chain || symbol !== 'USDT' || input.decimals !== USDT_DECIMALS) {
      throw new KuCoinPayoutError(
        'KuCoin Pay currently supports TRC20 USDT only',
        'rejected',
      )
    }
    if (!isValidPayoutAddress(input.chain, input.toAddress)) {
      throw new KuCoinPayoutError('Invalid TRON payout address', 'rejected')
    }
    try {
      const fee = await this.loadWithdrawalFee(input)
      const payout = await this.client.createPayout({
        amount: input.amount,
        batchName: `VRF Game ${input.requestId}`,
        chain,
        currency: symbol,
        decimals: input.decimals,
        merchantRef: input.requestId,
        receiverAddress: input.toAddress,
      })
      return {
        externalRefId: payout.batchNo,
        fee: fee.fee,
        platformFee: fee.platformFee,
        status: 'processing',
      }
    } catch (error) {
      throw mapPayoutError(error)
    }
  }

  private async queryWithdrawalInternal(
    requestId: string,
    batchId?: string,
  ): Promise<RawKuCoinWithdrawalEvent | null> {
    if (!this.isConfigured()) {
      throw paymentError('KuCoin Pay is not configured', 503)
    }
    const batch = await this.client.queryPayout(requestId)
    if (!batch || (batchId && batch.batchNo && batch.batchNo !== batchId)) {
      return null
    }
    return (
      parsePayout({ ...batch }).find(
        (event) => event.requestId === requestId,
      ) ?? null
    )
  }
}
