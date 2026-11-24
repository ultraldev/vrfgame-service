import type { AppConfig } from '@/lib/config'

import type { CryptoProvider } from '../crypto/port'
import type { FiatProvider } from '../fiat/port'
import { ProviderRegistry } from '../registry'
import { KuCoinPayAdapter } from './kucoin/adapter'
import { ZeffraAdapter } from './zeffra/adapter'

/**
 * Builds the provider adapters for each rail from configuration.
 *
 * Construction lives here rather than in the Fastify plugin so that onboarding a
 * provider is a change to one focused file: implement the port, then add it to
 * the array below. The plugin only assembles the module and never names a
 * provider.
 */
export function createCryptoProviders(
  config: AppConfig,
): ProviderRegistry<CryptoProvider> {
  return new ProviderRegistry<CryptoProvider>('crypto', [
    new KuCoinPayAdapter({
      apiBaseUrl: config.KUCOIN_PAY_API_BASE_URL,
      apiKey: config.KUCOIN_PAY_API_KEY,
      platformPublicKey: config.KUCOIN_PAY_PLATFORM_PUBLIC_KEY,
      privateKey: config.KUCOIN_PAY_PRIVATE_KEY,
      relayAuthBase64: config.KUCOIN_PAY_RELAY_AUTH_BASE64,
      subMerchantId: config.KUCOIN_PAY_SUB_MERCHANT_ID,
    }),
  ])
}

export function createFiatProviders(
  config: AppConfig,
): ProviderRegistry<FiatProvider> {
  return new ProviderRegistry<FiatProvider>('fiat', [
    new ZeffraAdapter({
      apiBaseUrl: config.ZEFFRA_API_BASE_URL,
      authReturnUrl: config.ZEFFRA_AUTH_RETURN_URL,
      enable3ds: config.ZEFFRA_ENABLE_3DS === '1',
      merchantCode: config.ZEFFRA_MERCHANT_CODE,
      notifyUrl: config.ZEFFRA_NOTIFY_URL,
      privateKey: config.ZEFFRA_PRIVATE_KEY,
      publicKey: config.ZEFFRA_PUBLIC_KEY,
      website: config.ZEFFRA_WEBSITE,
    }),
  ])
}
