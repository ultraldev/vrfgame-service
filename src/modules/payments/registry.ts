import { eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { serviceUnavailable } from '@/lib/domain-errors'

import type { CryptoProvider } from './crypto/port'
import type { FiatProvider } from './fiat/port'
import type { PaymentProviderBase, PaymentRail } from './port'

/**
 * Per-rail provider registry.
 *
 * The services used to hold one concrete adapter and call it as a singleton,
 * which silently assumed "one provider per rail, forever". A registry keeps that
 * assumption out of the business code: an order row carries the provider it was
 * created with, and the service asks the registry for the adapter that owns it.
 *
 * Registration order is meaningful: it decides which provider a route falls back
 * to when no provider is named explicitly.
 */
export class ProviderRegistry<T extends PaymentProviderBase> {
  readonly rail: PaymentRail
  private readonly byCode: Map<string, T>

  constructor(rail: PaymentRail, providers: readonly T[]) {
    this.rail = rail
    this.byCode = new Map(
      providers.map((provider) => [provider.code, provider]),
    )
  }

  list(): T[] {
    return [...this.byCode.values()]
  }

  has(code: string): boolean {
    return this.byCode.has(code)
  }

  find(code: string): T | null {
    return this.byCode.get(code) ?? null
  }

  /**
   * Resolves the adapter that owns an order. This is a lookup, not a guess: the
   * previous code used "the one adapter I hold", which would have submitted
   * another provider's withdrawal through the wrong API.
   */
  require(code: string): T {
    const provider = this.byCode.get(code)
    if (!provider) {
      throw serviceUnavailable(
        `Payment provider '${code}' is not registered for the ${this.rail} rail`,
      )
    }
    return provider
  }
}

export type CryptoProviders = ProviderRegistry<CryptoProvider>
export type FiatProviders = ProviderRegistry<FiatProvider>

/**
 * Registry lookup by provider id.
 *
 * Order and route rows store `providerId`, while registries are keyed by the
 * provider's stable code. Resolving through the database each time keeps a
 * single source of truth (the `payment_provider` table) instead of duplicating
 * the id-to-code mapping in every service.
 */
export async function findProviderById<T extends PaymentProviderBase>(
  db: Db,
  registry: ProviderRegistry<T>,
  providerId: string,
): Promise<T | null> {
  const provider = await db.query.paymentProvider.findFirst({
    columns: { code: true },
    where: eq(schema.paymentProvider.id, providerId),
  })
  if (!provider) {
    return null
  }
  return registry.find(provider.code)
}
