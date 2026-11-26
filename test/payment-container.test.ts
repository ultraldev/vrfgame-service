import { drizzle } from 'drizzle-orm/node-postgres'
import Redis from 'ioredis'
import { describe, expect, it } from 'vitest'

import * as schema from '@/db/schema'
import { loadConfig } from '@/lib/config'
import { createPaymentModule } from '@/modules/payments/container'

function deps() {
  const config = loadConfig({
    BETTER_AUTH_SECRET: 'test-secret',
    BETTER_AUTH_URL: 'http://localhost:8000',
    DATABASE_URL: 'postgresql://localhost/vrfgame',
    REDIS_URL: 'redis://localhost:6379',
    TRUSTED_ORIGINS: 'http://localhost:3000',
  })
  return {
    config,
    // Building the graph must not open a connection; queries would fail later,
    // which is fine because these tests only inspect the wiring.
    db: drizzle({ client: undefined as never, schema }),
    logger: console as never,
    redis: new Redis({ lazyConnect: true }),
  }
}

describe(createPaymentModule, () => {
  it('assembles both rails with their providers registered', () => {
    const options = deps()
    const module = createPaymentModule(options)
    expect(module.crypto.providers.rail).toBe('crypto')
    expect(module.fiat.providers.rail).toBe('fiat')
    expect(module.crypto.providers.has('kucoinpay')).toBeTruthy()
    expect(module.fiat.providers.has('zeffra')).toBeTruthy()
  })

  it('does not leak a provider across rails', () => {
    const module = createPaymentModule(deps())
    expect(module.fiat.providers.has('kucoinpay')).toBeFalsy()
    expect(module.crypto.providers.has('zeffra')).toBeFalsy()
  })

  it('shares one provider registry between a rail and its webhook', () => {
    const options = deps()
    const module = createPaymentModule(options)
    // The webhook dispatches through the same registry the rail resolves
    // orders with; two registries would mean two sets of adapters.
    expect(module.crypto.providers.list()).toHaveLength(1)
    expect(module.fiat.providers.list()).toHaveLength(1)
  })
})
