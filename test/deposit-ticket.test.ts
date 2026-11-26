import { generateKeyPairSync } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import { KuCoinPayAdapter } from '@/modules/payments/providers/kucoin/adapter'

const DEPOSIT_ADDRESS = 'TJQkdKTCjcnDnmg3CeRSgDdqaFoEvFLoBb'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  publicKeyEncoding: { format: 'pem', type: 'spki' },
})

function jsonResponse(payload: Record<string, unknown>) {
  return Response.json(payload, {
    headers: { 'Content-Type': 'application/json' },
    status: 200,
  })
}

function adapter() {
  return new KuCoinPayAdapter({
    apiBaseUrl: 'https://pay.example/api/kucoinpay',
    apiKey: 'api-key',
    platformPublicKey: publicKey,
    privateKey,
    subMerchantId: 'sub-merchant',
  })
}

/**
 * Regression guard for the deposit address.
 *
 * The crypto deposit flow must read the address from `DepositTicket.address`.
 * It previously reached into `providerPayload.address` with an `as` cast, which
 * silenced the compiler while the property did not exist at runtime: every
 * crypto deposit row was stored with a NULL address, and NULL is exactly the
 * value the reconciler cannot match a provider callback on.
 */
describe('crypto deposit ticket', () => {
  it('exposes the on-chain address as a first-class field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(() =>
        Promise.resolve(
          jsonResponse({
            code: '200',
            data: {
              address: DEPOSIT_ADDRESS,
              appPayUrl: 'https://pay.example/checkout/order-1',
              chain: 'trx',
              cryptoAmount: '10',
              cryptoCurrency: 'USDT',
              expireTime: 1_800_000_000_000,
              payOrderId: 'kpo_1',
              qrcodeUrl: 'https://pay.example/qr/order-1',
              requestId: 'deposit-order-1',
            },
            msg: 'success',
            success: true,
          }),
        ),
      ),
    )

    const ticket = await adapter().createDeposit({
      amount: 10_000_000n,
      asset: { chain: 'TRON', symbol: 'USDT' },
      currency: 'USDT',
      decimals: 6,
      requestId: 'deposit-order-1',
    })

    expect(ticket.address).toBe(DEPOSIT_ADDRESS)
    // The address must not also be smuggled through the opaque payload, or the
    // two copies can drift apart again.
    expect(ticket.providerPayload).not.toHaveProperty('address')
    expect(ticket.redirectUrl).toBe('https://pay.example/checkout/order-1')
    vi.unstubAllGlobals()
  })
})
