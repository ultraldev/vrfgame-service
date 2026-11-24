import { parseAmount } from '@/lib/money'
import { isRecord } from '@/lib/object'
import type {
  FiatDepositRequest,
  FiatOrderQuery,
  FiatPayoutAcknowledgement,
  FiatPayoutQuery,
  FiatPayoutRequest,
  FiatProvider,
} from '@/modules/payments/fiat/port'
import { paymentError } from '@/modules/payments/http'
import type {
  DepositEvent,
  DepositTicket,
  ParsedWebhook,
  PaymentEvent,
  RefundEvent,
  WithdrawalEvent,
} from '@/modules/payments/port'

import { ZeffraClient } from './client'
import { verifyRsaSha256 } from './signature'
import type { ZeffraConfig, ZeffraEvent, ZeffraOrderStatus } from './types'

const ORDER_DECIMALS = 2

function optionalString(value: unknown) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function eventStatus(status: number): 'pending' | 'succeeded' | 'failed' {
  if (status === 2) {
    return 'succeeded'
  }
  if (status === 3) {
    return 'failed'
  }
  return 'pending'
}

/** Zeffra status to the rail-neutral deposit status. */
function depositStatus(
  status: ZeffraOrderStatus | 'await_user' | undefined,
): DepositEvent['status'] {
  if (status === 'succeeded' || status === 'failed') {
    return status
  }
  return status === 'await_user' ? 'await_user' : 'pending'
}

function refundStatus(status: number): ZeffraOrderStatus {
  if (status === 3) {
    return 'succeeded'
  }
  if (status === 4) {
    return 'failed'
  }
  return 'pending'
}

function toMinorUnits(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw paymentError('Invalid Zeffra callback amount', 400)
  }
  return parseAmount(String(value), ORDER_DECIMALS)
}

/**
 * Maps the provider's own event object onto the rail-neutral event. The
 * provider shape stops here: nothing downstream sees `merchantOrderNo` /
 * `providerOrderNo` / `failReason`.
 */
function toPaymentEvent(event: ZeffraEvent): PaymentEvent {
  const base = {
    amount: event.amount,
    currency: event.currency,
    failureReason: event.failReason,
    merchantOrderNo: event.merchantOrderNo,
    providerPayload: event.providerPayload,
  }
  if (event.type === 'refund') {
    const refund: RefundEvent = {
      ...base,
      providerOrderId: event.providerOrderNo,
      status: event.status,
      type: 'refund',
    }
    return refund
  }
  if (event.type === 'payout') {
    const withdrawal: WithdrawalEvent = {
      ...base,
      providerOrderId: event.providerOrderNo,
      status: event.status === 'pending' ? 'processing' : event.status,
      type: 'withdrawal',
    }
    return withdrawal
  }
  const deposit: DepositEvent = {
    ...base,
    providerOrderId: event.providerOrderNo,
    status: depositStatus(event.status),
    type: 'deposit',
  }
  return deposit
}

function parseWebhookEvent(rawBody: Buffer, providerCode: string): ZeffraEvent {
  function invalid(detail: string) {
    return paymentError(`${providerCode} callback ${detail}`, 400)
  }
  let value: unknown
  try {
    value = JSON.parse(rawBody.toString('utf-8'))
  } catch {
    throw invalid('body is not valid JSON')
  }
  if (!isRecord(value)) {
    throw invalid('body is not a JSON object')
  }
  const payload = value
  const merchantOrderNo = String(payload.merchant_order_no)
  if (!merchantOrderNo) {
    throw invalid('is missing the order number')
  }
  if (payload.refund_no !== undefined) {
    return {
      amount: toMinorUnits(payload.refund_amount),
      currency: String(payload.refund_currency ?? payload.currency ?? ''),
      failReason: optionalString(payload.fail_reason),
      merchantOrderNo,
      providerOrderNo: String(payload.refund_no),
      providerPayload: payload,
      status: refundStatus(Number(payload.refund_status)),
      type: 'refund',
    }
  }
  const common = {
    amount: toMinorUnits(payload.amount),
    currency: String(payload.currency ?? ''),
    failReason: optionalString(payload.fail_reason),
    merchantOrderNo,
    providerOrderNo: String(payload.order_no),
    providerPayload: payload,
    status: eventStatus(Number(payload.status)),
  }
  return payload.identifier === undefined
    ? { ...common, type: 'deposit' }
    : { ...common, type: 'payout' }
}

export class ZeffraAdapter implements FiatProvider {
  readonly code = 'zeffra'
  readonly orderDecimals = ORDER_DECIMALS
  readonly providerCode = 'zeffra'
  readonly rail = 'fiat' as const
  private readonly client: ZeffraClient
  private readonly config: ZeffraConfig

  constructor(config: ZeffraConfig) {
    this.config = config
    this.client = new ZeffraClient(config)
  }

  isConfigured() {
    return this.client.isConfigured()
  }

  async createDeposit(input: FiatDepositRequest): Promise<DepositTicket> {
    if (!this.config.authReturnUrl || !this.config.notifyUrl) {
      throw paymentError('Zeffra return or notify URL is not configured', 503)
    }
    const result = await this.client.createDeposit({
      amount: input.amount,
      authReturnUrl: this.config.authReturnUrl,
      billing: input.billing ?? {},
      currency: input.currency,
      device: input.device,
      merchantOrderNo: input.merchantOrderNo,
      notifyUrl: this.config.notifyUrl,
      providerPaymentCode: input.providerPaymentCode,
      userId: input.userId,
      userRegisteredAt: input.userRegisteredAt,
    })
    return {
      // Fiat deposits redirect the payer; there is no address to send funds to.
      address: null,
      expiresAt: null,
      providerOrderId: result.providerOrderNo,
      providerPayload: {
        authUrl: result.authUrl ?? null,
        needAuth: result.needAuth,
      },
      redirectUrl: result.authUrl ?? null,
    }
  }

  async queryDeposit(merchantOrderNo: string): Promise<FiatOrderQuery> {
    const result = await this.client.queryDeposit(merchantOrderNo)
    if (!result.found) {
      return {
        found: false,
        reason: result.reason,
        ...(result.failureReason === undefined
          ? {}
          : { failureReason: result.failureReason }),
      }
    }
    return {
      failureReason: result.failReason,
      found: true,
      providerOrderId: result.providerOrderNo,
      providerPayload: result.providerPayload,
      status: result.status,
    }
  }

  async createPayout(
    input: FiatPayoutRequest,
  ): Promise<FiatPayoutAcknowledgement> {
    if (!this.config.notifyUrl) {
      throw paymentError('Zeffra notify URL is not configured', 503)
    }
    const result = await this.client.createPayout({
      amount: input.amount,
      bankCode: input.bankCode,
      currency: input.currency,
      ext1: input.ext1,
      ext2: input.ext2,
      ext3: input.ext3,
      merchantOrderNo: input.merchantOrderNo,
      notifyUrl: this.config.notifyUrl,
      providerPaymentCode: input.providerPaymentCode,
      receiveAccount: input.receiveAccount,
      receiveAccountExpireAt: input.receiveAccountExpireAt,
      recipient: input.recipient,
      userId: input.userId,
    })
    return {
      confirmUrl: result.confirmUrl ?? null,
      needUserConfirm: result.needUserConfirm,
      providerOrderId: result.providerOrderNo,
      providerPayload: {},
    }
  }

  async queryPayout(merchantOrderNo: string): Promise<FiatPayoutQuery> {
    const result = await this.client.queryPayout(merchantOrderNo)
    if (!result.found) {
      return {
        found: false,
        reason: result.reason,
        ...(result.failureReason === undefined
          ? {}
          : { failureReason: result.failureReason }),
      }
    }
    return {
      confirmUrl: result.confirmUrl,
      failureReason: result.failReason,
      found: true,
      needUserConfirm: result.needUserConfirm,
      providerOrderId: result.providerOrderNo,
      providerPayload: result.providerPayload,
      status: result.status,
    }
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | undefined>) {
    const signature = headers['x-sign']
    const publicKey = this.config.publicKey?.trim()
    if (!signature || !publicKey) {
      return false
    }
    return verifyRsaSha256(rawBody.toString('utf-8'), signature, publicKey)
  }

  parseWebhook = (rawBody: Buffer): ParsedWebhook => {
    const event = parseWebhookEvent(rawBody, this.code)
    return { events: [toPaymentEvent(event)], payload: event.providerPayload }
  }
}
