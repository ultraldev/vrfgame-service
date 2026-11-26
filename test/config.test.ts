import { describe, expect, it } from 'vitest'

import { loadConfig } from '@/lib/config'

describe(loadConfig, () => {
  it('provides development defaults', () => {
    const config = loadConfig({
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'http://localhost:8000',
      DATABASE_URL: 'postgresql://localhost/vrfgame',
      REDIS_URL: 'redis://localhost:6379',
      TRUSTED_ORIGINS: 'http://localhost:3000',
    })

    expect(config).toStrictEqual({
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'http://localhost:8000',
      DATABASE_URL: 'postgresql://localhost/vrfgame',
      HOST: 'localhost',
      KUCOIN_PAY_API_BASE_URL: 'https://pay.tunas.io/api/kucoinpay',
      LOG_LEVEL: 'info',
      NODE_ENV: 'development',
      PORT: 8000,
      REDIS_URL: 'redis://localhost:6379',
      TRUSTED_ORIGINS: ['http://localhost:3000'],
      WITHDRAW_WAGERING_RATIO: 3,
      ZEFFRA_API_BASE_URL: 'https://api.zeffra.com',
      ZEFFRA_ENABLE_3DS: '1',
      authProviders: {
        google: null,
        siwe: { domain: 'localhost' },
        telegram: null,
      },
      emailDelivery: null,
      objectStorage: null,
      seedEncryption: null,
    })
  })

  it('coerces the port and preserves explicit settings', () => {
    const config = loadConfig({
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'http://localhost:8000',
      DATABASE_URL: 'postgresql://localhost/vrfgame_test',
      HOST: '127.0.0.1',
      LOG_LEVEL: 'debug',
      NODE_ENV: 'test',
      PORT: '9000',
      REDIS_URL: 'redis://localhost:6380',
      TRUSTED_ORIGINS: 'http://localhost:3000',
    })

    expect(config).toStrictEqual({
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'http://localhost:8000',
      DATABASE_URL: 'postgresql://localhost/vrfgame_test',
      HOST: '127.0.0.1',
      KUCOIN_PAY_API_BASE_URL: 'https://pay.tunas.io/api/kucoinpay',
      LOG_LEVEL: 'debug',
      NODE_ENV: 'test',
      PORT: 9000,
      REDIS_URL: 'redis://localhost:6380',
      TRUSTED_ORIGINS: ['http://localhost:3000'],
      WITHDRAW_WAGERING_RATIO: 3,
      ZEFFRA_API_BASE_URL: 'https://api.zeffra.com',
      ZEFFRA_ENABLE_3DS: '1',
      authProviders: {
        google: null,
        siwe: { domain: 'localhost' },
        telegram: null,
      },
      emailDelivery: null,
      objectStorage: null,
      seedEncryption: null,
    })
  })

  it('accepts valid cross-subdomain cookie hosts', () => {
    const config = loadConfig({
      AUTH_COOKIE_DOMAIN: 'example.com',
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'https://api.example.com',
      DATABASE_URL: 'postgresql://localhost/vrfgame',
      REDIS_URL: 'redis://localhost:6379',
      TRUSTED_ORIGINS: 'https://example.com',
    })

    expect(config.AUTH_COOKIE_DOMAIN).toBe('example.com')
  })

  it('rejects cookie domains with schemes or paths', () => {
    for (const domain of [
      'https://example.com',
      'example.com/path',
      'api.example.com:443',
    ]) {
      expect(() =>
        loadConfig({
          AUTH_COOKIE_DOMAIN: domain,
          BETTER_AUTH_SECRET: 'test-secret',
          BETTER_AUTH_URL: 'https://api.example.com',
          DATABASE_URL: 'postgresql://localhost/vrfgame',
          REDIS_URL: 'redis://localhost:6379',
          TRUSTED_ORIGINS: 'https://example.com',
        }),
      ).toThrow('AUTH_COOKIE_DOMAIN')
    }
  })

  it('rejects invalid configuration', () => {
    expect(() => loadConfig({ PORT: 'invalid' })).toThrow(
      'Invalid environment configuration',
    )
  })

  it('normalizes configured integrations once during startup', () => {
    const config = loadConfig({
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'https://api.example.com',
      CLOUDFLARE_ACCOUNT_ID: 'account-1',
      DATABASE_URL: 'postgresql://localhost/vrfgame',
      EMAIL_FROM: 'VRF Game <test@example.com>',
      GOOGLE_CLIENT_ID: 'google-client-id',
      GOOGLE_CLIENT_SECRET: 'google-client-secret',
      R2_ACCESS_KEY_ID: 'access-key',
      R2_CDN_BUCKET: 'assets',
      R2_PUBLIC_URL: 'https://assets.example.com',
      R2_SECRET_ACCESS_KEY: 'secret-key',
      REDIS_URL: 'redis://localhost:6379',
      RESEND_API_KEY: 'resend-key',
      SEED_ENCRYPTION_ACTIVE_KEY_ID: '2026-11',
      SEED_ENCRYPTION_KEYS: JSON.stringify({
        '2026-11': '11'.repeat(32),
      }),
      SIWE_DOMAIN: 'game.example.com',
      TELEGRAM_BOT_TOKEN: 'telegram-token',
      TELEGRAM_BOT_USERNAME: 'vrf_game_bot',
      TELEGRAM_OIDC_CLIENT_ID: 'telegram-client-id',
      TELEGRAM_OIDC_CLIENT_SECRET: 'telegram-client-secret',
      TRUSTED_ORIGINS: 'https://example.com',
    })

    expect(config.authProviders).toStrictEqual({
      google: {
        clientId: 'google-client-id',
        clientSecret: 'google-client-secret',
      },
      siwe: { domain: 'game.example.com' },
      telegram: {
        botToken: 'telegram-token',
        botUsername: 'vrf_game_bot',
        clientId: 'telegram-client-id',
        clientSecret: 'telegram-client-secret',
      },
    })
    expect(config.emailDelivery).toStrictEqual({
      apiKey: 'resend-key',
      from: 'VRF Game <test@example.com>',
    })
    expect(config.objectStorage).toStrictEqual({
      accessKeyId: 'access-key',
      accountId: 'account-1',
      bucket: 'assets',
      publicUrl: 'https://assets.example.com',
      secretAccessKey: 'secret-key',
    })
    expect(config.seedEncryption).toStrictEqual({
      activeKeyId: '2026-11',
      keys: { '2026-11': '11'.repeat(32) },
    })
  })

  it('requires complete Google credentials when any are configured', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'http://localhost:8000',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        GOOGLE_CLIENT_ID: 'google-client-id',
        REDIS_URL: 'redis://localhost:6379',
        TRUSTED_ORIGINS: 'http://localhost:3000',
      }),
    ).toThrow(
      'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together',
    )
  })

  it('requires complete Telegram OIDC credentials when any are configured', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'http://localhost:8000',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        REDIS_URL: 'redis://localhost:6379',
        TELEGRAM_BOT_TOKEN: 'bot-token',
        TRUSTED_ORIGINS: 'http://localhost:3000',
      }),
    ).toThrow('must be configured together')
  })

  it('requires complete email credentials when any are configured', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'http://localhost:8000',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        EMAIL_FROM: 'VRF Game <test@example.com>',
        REDIS_URL: 'redis://localhost:6379',
        TRUSTED_ORIGINS: 'http://localhost:3000',
      }),
    ).toThrow('EMAIL_FROM and RESEND_API_KEY must be configured together')
  })

  it('requires complete R2 credentials when any are configured', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'http://localhost:8000',
        CLOUDFLARE_ACCOUNT_ID: 'account-1',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        REDIS_URL: 'redis://localhost:6379',
        TRUSTED_ORIGINS: 'http://localhost:3000',
      }),
    ).toThrow('must be configured together')
  })

  it('requires complete KuCoin credentials when any are configured', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'http://localhost:8000',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        KUCOIN_PAY_API_KEY: 'api-key',
        REDIS_URL: 'redis://localhost:6379',
        TRUSTED_ORIGINS: 'http://localhost:3000',
      }),
    ).toThrow('must be configured together')
  })

  it('requires complete Zeffra credentials when any are configured', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'http://localhost:8000',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        REDIS_URL: 'redis://localhost:6379',
        TRUSTED_ORIGINS: 'http://localhost:3000',
        ZEFFRA_MERCHANT_CODE: 'merchant-1',
      }),
    ).toThrow('must be configured together')
  })

  it('requires seed encryption keys in production', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'https://api.example.com',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        EMAIL_FROM: 'VRF Game <test@example.com>',
        NODE_ENV: 'production',
        REDIS_URL: 'redis://localhost:6379',
        RESEND_API_KEY: 'resend-test-key',
        TRUSTED_ORIGINS: 'https://example.com',
      }),
    ).toThrow('SEED_ENCRYPTION_KEYS is required in production')
  })

  it('validates the seed encryption keyring', () => {
    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'https://api.example.com',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        EMAIL_FROM: 'VRF Game <test@example.com>',
        NODE_ENV: 'production',
        REDIS_URL: 'redis://localhost:6379',
        RESEND_API_KEY: 'resend-test-key',
        SEED_ENCRYPTION_ACTIVE_KEY_ID: '2026-11',
        SEED_ENCRYPTION_KEYS: JSON.stringify({
          '2026-11': '11'.repeat(32),
        }),
        TRUSTED_ORIGINS: 'https://example.com',
      }),
    ).not.toThrow()

    expect(() =>
      loadConfig({
        BETTER_AUTH_SECRET: 'test-secret',
        BETTER_AUTH_URL: 'https://api.example.com',
        DATABASE_URL: 'postgresql://localhost/vrfgame',
        EMAIL_FROM: 'VRF Game <test@example.com>',
        NODE_ENV: 'production',
        REDIS_URL: 'redis://localhost:6379',
        RESEND_API_KEY: 'resend-test-key',
        SEED_ENCRYPTION_ACTIVE_KEY_ID: 'missing',
        SEED_ENCRYPTION_KEYS: JSON.stringify({
          '2026-11': '11'.repeat(32),
        }),
        TRUSTED_ORIGINS: 'https://example.com',
      }),
    ).toThrow('Active seed encryption key not found')
  })
})
