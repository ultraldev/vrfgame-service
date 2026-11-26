import { describe, expect, it } from 'vitest'

import type { CryptoProvider } from '@/modules/payments/crypto/port'
import type { FiatProvider } from '@/modules/payments/fiat/port'
import { ProviderRegistry } from '@/modules/payments/registry'

function cryptoProvider(code: string): CryptoProvider {
  return {
    assetDecimals: () => 6,
    code,
    createDeposit: () => Promise.reject(new Error('not used')),
    isConfigured: () => true,
    isValidAddress: () => true,
    parseWebhook: () => ({ events: [], payload: {} }),
    queryDeposit: () => Promise.resolve(null),
    queryWithdrawal: () => Promise.resolve(null),
    quoteWithdrawal: () => Promise.reject(new Error('not used')),
    rail: 'crypto',
    submitWithdrawal: () => Promise.reject(new Error('not used')),
    verifyWebhook: () => true,
  }
}

function fiatProvider(code: string): FiatProvider {
  return {
    code,
    createDeposit: () => Promise.reject(new Error('not used')),
    createPayout: () => Promise.reject(new Error('not used')),
    isConfigured: () => true,
    orderDecimals: 2,
    parseWebhook: () => ({ events: [], payload: {} }),
    queryDeposit: () => Promise.resolve({ found: false, reason: 'not_found' }),
    queryPayout: () => Promise.resolve({ found: false, reason: 'not_found' }),
    rail: 'fiat',
    verifyWebhook: () => true,
  }
}

describe(ProviderRegistry, () => {
  it('resolves a provider by its code', () => {
    const registry = new ProviderRegistry('crypto', [
      cryptoProvider('kucoinpay'),
      cryptoProvider('binancepay'),
    ])
    expect(registry.require('kucoinpay').code).toBe('kucoinpay')
    expect(registry.require('binancepay').code).toBe('binancepay')
    expect(registry.list()).toHaveLength(2)
    expect(registry.rail).toBe('crypto')
  })

  it('refuses to resolve a provider it does not own', () => {
    const registry = new ProviderRegistry('fiat', [fiatProvider('zeffra')])
    expect(() => registry.require('kucoinpay')).toThrow(
      "Payment provider 'kucoinpay' is not registered for the fiat rail",
    )
    expect(registry.find('kucoinpay')).toBeNull()
  })

  it('keeps rails separate', () => {
    const crypto = new ProviderRegistry('crypto', [cryptoProvider('shared')])
    const fiat = new ProviderRegistry('fiat', [fiatProvider('shared')])
    expect(crypto.require('shared').rail).toBe('crypto')
    expect(fiat.require('shared').rail).toBe('fiat')
  })
})
