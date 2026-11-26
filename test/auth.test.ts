import { build } from '@test/helper'
import { describe, expect, it, vi } from 'vitest'

import { createAuth } from '@/lib/auth'
import { loadConfig } from '@/lib/config'

function session(user: Record<string, unknown> = {}) {
  const now = new Date()
  return {
    session: {
      createdAt: now,
      expiresAt: new Date(now.getTime() + 86_400_000),
      id: 'session-1',
      impersonatedBy: null,
      ipAddress: null,
      token: 'token-1',
      updatedAt: now,
      userAgent: null,
      userId: 'user-1',
    },
    user: {
      createdAt: now,
      email: 'user@example.com',
      emailVerified: true,
      id: 'user-1',
      image: null,
      name: 'Test User',
      updatedAt: now,
      ...user,
    },
  }
}

describe('auth', () => {
  it('allows anonymous optional requests', async () => {
    const app = await build((instance) => {
      instance.get(
        '/test/optional',
        { preHandler: instance.auth.optional },
        (request) => ({ userId: request.user?.id ?? null }),
      )
    })
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject({
      method: 'GET',
      url: '/test/optional',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toStrictEqual({ userId: null })
  })

  it('rejects required requests without a session', async () => {
    const app = await build((instance) => {
      instance.get(
        '/test/required',
        { preHandler: instance.auth.required },
        () => ({ ok: true }),
      )
    })
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject({
      method: 'GET',
      url: '/test/required',
    })

    expect(response.statusCode).toBe(401)
  })

  it('loads the current user for required requests', async () => {
    const app = await build((instance) => {
      instance.get(
        '/test/required',
        { preHandler: instance.auth.required },
        (request) => {
          const { session: currentSession, user } =
            instance.auth.session(request)
          return { sessionId: currentSession.id, userId: user.id }
        },
      )
    })
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)

    const response = await app.inject({
      method: 'GET',
      url: '/test/required',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toStrictEqual({
      sessionId: 'session-1',
      userId: 'user-1',
    })
  })

  it('rejects missing auth context', async () => {
    const app = await build((instance) => {
      instance.get('/test/session', (request) => {
        const { user } = instance.auth.session(request)
        return { userId: user.id }
      })
    })

    const response = await app.inject({
      method: 'GET',
      url: '/test/session',
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toStrictEqual({
      error: 'Unauthorized',
      message: 'Authentication required',
      statusCode: 401,
    })
  })

  it('enforces role requirements', async () => {
    const app = await build((instance) => {
      instance.get(
        '/test/admin',
        { preHandler: instance.auth.roles(['admin']) },
        () => ({ ok: true }),
      )
    })
    vi.spyOn(app.auth.api, 'getSession')
      .mockResolvedValueOnce(session({ role: 'user' }) as never)
      .mockResolvedValueOnce(session({ role: 'admin' }) as never)

    const denied = await app.inject({ method: 'GET', url: '/test/admin' })
    const allowed = await app.inject({ method: 'GET', url: '/test/admin' })

    expect(denied.statusCode).toBe(403)
    expect(allowed.statusCode).toBe(200)
  })

  it('configures email verification and password reset delivery', async () => {
    const app = await build()

    expect(
      app.auth.instance.options.emailVerification?.sendVerificationEmail,
    ).toBeTypeOf('function')
    expect(
      app.auth.instance.options.emailAndPassword?.sendResetPassword,
    ).toBeTypeOf('function')
    expect(
      app.auth.instance.options.emailAndPassword?.revokeSessionsOnPasswordReset,
    ).toBeTruthy()
  })

  it('blocks Better Auth hard-delete endpoints', async () => {
    const app = await build()

    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/api/v1/auth/delete-user' }),
      app.inject({ method: 'POST', url: '/api/v1/auth/admin/remove-user' }),
      app.inject({ method: 'GET', url: '/api/v1/auth/delete-user/callback' }),
      app.inject({ method: 'POST', url: '/api/v1/auth/admin/set-role' }),
      app.inject({ method: 'POST', url: '/api/v1/auth/admin/ban-user' }),
      app.inject({ method: 'POST', url: '/api/v1/auth/admin/update-user' }),
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/admin/impersonate-user',
      }),
    ])

    expect(responses.map((response) => response.statusCode)).toStrictEqual([
      404, 404, 404, 404, 404, 404, 404,
    ])
  })

  it('rejects banned users', async () => {
    const app = await build((instance) => {
      instance.get(
        '/test/required',
        { preHandler: instance.auth.required },
        () => ({ ok: true }),
      )
    })
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      session({ banReason: 'fraud', banned: true }) as never,
    )

    const response = await app.inject({
      method: 'GET',
      url: '/test/required',
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ code: 'user_banned' })
  })

  it('rejects expired virtual accounts', async () => {
    const app = await build((instance) => {
      instance.get(
        '/test/required',
        { preHandler: instance.auth.required },
        () => ({ ok: true }),
      )
    })
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      session({
        fundMode: 'virtual',
        operatorExpiresAt: new Date(Date.now() - 1000),
      }) as never,
    )

    const response = await app.inject({
      method: 'GET',
      url: '/test/required',
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({
      code: 'virtual_account_expired',
    })
  })
})

describe('auth providers', () => {
  it('omits optional providers when their configuration is absent', async () => {
    const app = await build()
    const config = loadConfig({
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'http://localhost:8000',
      DATABASE_URL: 'postgresql://localhost/vrfgame',
      REDIS_URL: 'redis://localhost:6379',
      TRUSTED_ORIGINS: 'http://localhost:3000',
    })
    const auth = createAuth(app.db, config)
    const pluginIds = auth.options.plugins?.map((plugin) => plugin.id)

    expect(pluginIds).not.toContain('telegram')
    expect(auth.options.socialProviders?.google).toBeUndefined()
  })

  it('registers Google, Telegram, Passkey and SIWE', async () => {
    const app = await build()
    const config = loadConfig({
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'http://localhost:8000',
      DATABASE_URL: 'postgresql://localhost/vrfgame',
      GOOGLE_CLIENT_ID: 'google-client-id',
      GOOGLE_CLIENT_SECRET: 'google-client-secret',
      REDIS_URL: 'redis://localhost:6379',
      SIWE_DOMAIN: 'localhost',
      TELEGRAM_BOT_TOKEN: 'telegram-bot-token',
      TELEGRAM_BOT_USERNAME: 'telegram_bot',
      TELEGRAM_OIDC_CLIENT_ID: 'telegram-client-id',
      TELEGRAM_OIDC_CLIENT_SECRET: 'telegram-client-secret',
      TRUSTED_ORIGINS: 'http://localhost:3000',
    })
    const auth = createAuth(app.db, config)
    const pluginIds = auth.options.plugins?.map((plugin) => plugin.id)

    expect(pluginIds).toStrictEqual(
      expect.arrayContaining([
        'admin',
        'passkey',
        'siwe',
        'siwe-link',
        'telegram',
      ]),
    )
    expect(auth.options.socialProviders?.google).toMatchObject({
      clientId: 'google-client-id',
      clientSecret: 'google-client-secret',
    })
    expect(
      auth.options.account?.accountLinking?.trustedProviders,
    ).toStrictEqual(['telegram-oidc'])
  })
})
