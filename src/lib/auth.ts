import { passkey } from '@better-auth/passkey'
import { APIError, betterAuth } from 'better-auth'
import { telegram } from 'better-auth-telegram'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { generateRandomString } from 'better-auth/crypto'
import { admin, siwe } from 'better-auth/plugins'
import { and, eq } from 'drizzle-orm'
import {
  createPublicClient,
  getAddress,
  http,
  isHex,
  verifyMessage,
} from 'viem'
import { mainnet } from 'viem/chains'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { API_PREFIX } from '@/lib/api'
import { siweLink } from '@/lib/auth/siwe-link'
import type { AppConfig } from '@/lib/config'
import { createEmailService } from '@/lib/email'
import { isRecord } from '@/lib/object'

const DISABLED_AUTH_PATHS = [
  '/delete-user',
  '/delete-user/callback',
  '/admin/ban-user',
  '/admin/create-user',
  '/admin/get-user',
  '/admin/has-permission',
  '/admin/impersonate-user',
  '/admin/list-user-sessions',
  '/admin/list-users',
  '/admin/remove-user',
  '/admin/revoke-user-session',
  '/admin/revoke-user-sessions',
  '/admin/set-role',
  '/admin/set-user-password',
  '/admin/stop-impersonating',
  '/admin/unban-user',
  '/admin/update-user',
] as const

export function cookieFromContext(context: unknown) {
  if (!context || typeof context !== 'object') {
    return
  }
  // The auth library hands over a loosely typed context; each level is narrowed
  // structurally instead of asserting the whole shape in one cast.
  const request = 'request' in context ? context.request : undefined
  const requestHeaders =
    request && typeof request === 'object' && 'headers' in request
      ? request.headers
      : undefined
  const headers =
    requestHeaders ?? ('headers' in context ? context.headers : undefined)
  if (headers instanceof Headers) {
    return headers.get('cookie') ?? undefined
  }
  if (isRecord(headers)) {
    const cookie = headers.cookie ?? headers.Cookie
    return typeof cookie === 'string' ? cookie : undefined
  }
}

export interface CreateAuthOptions {
  onUserCreated?: (userId: string, context: unknown) => Promise<void>
}

export function createAuth(
  database: Db,
  config: AppConfig,
  options: CreateAuthOptions = {},
) {
  const isProduction = config.NODE_ENV === 'production'
  const email = createEmailService(config)
  const {
    google,
    telegram: telegramProvider,
    siwe: siweSettings,
  } = config.authProviders
  const adapter = drizzleAdapter(database, {
    provider: 'pg',
    schema,
  })

  return betterAuth({
    account: {
      accountLinking: {
        // Explicit linking from account settings may use a provider identity
        // whose email differs from the local account. Telegram OIDC is the only
        // implicit-link exception because it cannot return a verified email.
        allowDifferentEmails: true,
        enabled: true,
        trustedProviders: ['telegram-oidc'],
      },
    },
    advanced: {
      defaultCookieAttributes: {
        path: '/',
        sameSite: isProduction ? 'none' : 'lax',
        secure: isProduction,
      },
      useSecureCookies: isProduction,
      ...(config.AUTH_COOKIE_DOMAIN
        ? {
            crossSubDomainCookies: {
              domain: config.AUTH_COOKIE_DOMAIN,
              enabled: true,
            },
          }
        : {}),
    },
    basePath: `${API_PREFIX}/auth`,
    baseURL: config.BETTER_AUTH_URL,
    database: adapter,
    databaseHooks: {
      user: {
        create: {
          after: async (user, context) => {
            if (!options.onUserCreated) {
              return
            }
            await options.onUserCreated(user.id, context).catch(() => {
              // Post-registration work must never block registration.
            })
          },
          before: async (user) => {
            const requested = user.currency
            if (typeof requested !== 'string' || requested.length === 0) {
              return
            }
            const active = await database.query.currency.findFirst({
              columns: { code: true },
              where: and(
                eq(schema.currency.code, requested),
                eq(schema.currency.enabled, true),
              ),
            })
            if (!active) {
              throw new APIError('BAD_REQUEST', {
                message: 'The selected currency is not available',
              })
            }
          },
        },
      },
    },
    disabledPaths: [...DISABLED_AUTH_PATHS],
    emailAndPassword: {
      autoSignIn: false,
      enabled: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await email.sendPasswordResetEmail({
          email: user.email,
          name: user.name,
          url,
        })
      },
    },
    emailVerification: {
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await email.sendVerificationEmail({
          email: user.email,
          name: user.name,
          url,
        })
      },
    },
    plugins: [
      admin(),
      passkey(),
      siwe({
        anonymous: true,
        domain: siweSettings.domain,
        emailDomainName: 'wallet.local',
        ensLookup: async ({ walletAddress }) => {
          try {
            const client = createPublicClient({
              chain: mainnet,
              transport: http(),
            })
            const address = getAddress(walletAddress)
            const name = await client.getEnsName({ address })
            const avatar = name ? await client.getEnsAvatar({ name }) : null
            return {
              avatar: avatar ?? '',
              name: name ?? walletAddress,
            }
          } catch {
            return {
              avatar: '',
              name: walletAddress,
            }
          }
        },
        getNonce: () =>
          Promise.resolve(generateRandomString(32, 'a-z', 'A-Z', '0-9')),
        verifyMessage: async ({ address, message, signature }) => {
          try {
            if (!isHex(signature)) {
              return false
            }
            return await verifyMessage({
              address: getAddress(address),
              message,
              signature,
            })
          } catch {
            return false
          }
        },
      }),
      siweLink(),
      ...(telegramProvider
        ? [
            telegram({
              botToken: telegramProvider.botToken,
              botUsername: telegramProvider.botUsername,
              loginWidget: false,
              oidc: {
                clientId: telegramProvider.clientId,
                clientSecret: telegramProvider.clientSecret,
                enabled: true,
              },
            }),
          ]
        : []),
    ],
    secret: config.BETTER_AUTH_SECRET,
    socialProviders: google
      ? {
          google: {
            clientId: google.clientId,
            clientSecret: google.clientSecret,
          },
        }
      : {},
    trustedOrigins: config.TRUSTED_ORIGINS,
    user: {
      additionalFields: {
        accountType: {
          input: false,
          required: false,
          type: 'string',
        },
        // The signup form may pick a currency, but the value is not trusted:
        // `databaseHooks.user.create.before` rejects currencies that are not
        // enabled, so a client cannot select an unknown or disabled one.
        currency: {
          input: true,
          required: false,
          type: 'string',
        },
        fundMode: {
          input: false,
          required: false,
          type: 'string',
        },
        operatorExpiresAt: {
          input: false,
          required: false,
          type: 'date',
        },
        operatorNote: {
          input: false,
          required: false,
          type: 'string',
        },
        operatorOwner: {
          input: false,
          required: false,
          type: 'string',
        },
        referredBy: {
          input: true,
          required: false,
          type: 'string',
        },
        uid: {
          input: false,
          required: false,
          type: 'number',
        },
      },
      deleteUser: {
        // Financial and gaming history must be preserved. Account deletion is
        // handled by a business endpoint that anonymizes the user instead.
        enabled: false,
      },
    },
  })
}

export type Auth = ReturnType<typeof createAuth>
