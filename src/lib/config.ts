import { config } from 'dotenv'
import * as z from 'zod'

config({ path: ['.env.local', '.env'], quiet: true })

const logLevels = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const

const seedKeyringSchema = z.record(
  z.string().regex(/^[^:]+$/u),
  z.string().regex(/^[a-fA-F0-9]{64}$/u),
)

const cookieDomainSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) =>
      value.length <= 253 &&
      !value.includes('/') &&
      !value.includes(':') &&
      !value.includes(' ') &&
      /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/u.test(
        value,
      ),
    'AUTH_COOKIE_DOMAIN must be a valid hostname without a scheme or path',
  )

const trustedOriginSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/'
    )
  }, 'TRUSTED_ORIGINS must contain bare http(s) origins')

const envSchema = z
  .object({
    AUTH_COOKIE_DOMAIN: cookieDomainSchema.optional(),
    BETTER_AUTH_SECRET: z.string().min(1),
    BETTER_AUTH_URL: z.url(),
    BET_MAX_AMOUNT: z.string().trim().min(1).optional(),
    BET_MIN_AMOUNT: z.string().trim().min(1).optional(),
    CLOUDFLARE_ACCOUNT_ID: z.string().trim().min(1).optional(),
    DATABASE_URL: z.string().min(1),
    EMAIL_FROM: z.string().trim().min(1).optional(),
    EMAIL_TEMPLATE_DIR: z.string().trim().min(1).optional(),
    GOOGLE_CLIENT_ID: z.string().trim().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().trim().min(1).optional(),
    HOST: z.string().trim().min(1).default('localhost'),
    KUCOIN_PAY_API_BASE_URL: z
      .url()
      .default('https://pay.tunas.io/api/kucoinpay'),
    KUCOIN_PAY_API_KEY: z.string().trim().min(1).optional(),
    KUCOIN_PAY_PLATFORM_PUBLIC_KEY: z.string().trim().min(1).optional(),
    KUCOIN_PAY_PRIVATE_KEY: z.string().trim().min(1).optional(),
    KUCOIN_PAY_RELAY_AUTH_BASE64: z.string().trim().min(1).optional(),
    KUCOIN_PAY_SUB_MERCHANT_ID: z.string().trim().min(1).optional(),
    LOG_LEVEL: z.enum(logLevels).default('info'),
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PAYOUT_MAX_AMOUNT: z.string().trim().min(1).optional(),
    PORT: z.coerce.number().int().min(1).max(65_535).default(8000),
    R2_ACCESS_KEY_ID: z.string().trim().min(1).optional(),
    R2_CDN_BUCKET: z.string().trim().min(1).optional(),
    R2_PUBLIC_URL: z.url().optional(),
    R2_SECRET_ACCESS_KEY: z.string().trim().min(1).optional(),
    REDIS_URL: z.string().min(1),
    RESEND_API_KEY: z.string().trim().min(1).optional(),
    SEED_ENCRYPTION_ACTIVE_KEY_ID: z.string().trim().min(1).optional(),
    SEED_ENCRYPTION_KEYS: z.string().trim().min(1).optional(),
    SIWE_DOMAIN: z.string().trim().min(1).optional(),
    TELEGRAM_BOT_TOKEN: z.string().trim().min(1).optional(),
    TELEGRAM_BOT_USERNAME: z.string().trim().min(1).optional(),
    TELEGRAM_OIDC_CLIENT_ID: z.string().trim().min(1).optional(),
    TELEGRAM_OIDC_CLIENT_SECRET: z.string().trim().min(1).optional(),
    TRUSTED_ORIGINS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(trustedOriginSchema).min(1)),
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    WITHDRAW_WAGERING_RATIO: z.coerce.number().int().min(0).default(3),
    WITHDRAW_WAGERING_REPORTING_CURRENCY: z.string().trim().min(1).optional(),
    ZEFFRA_API_BASE_URL: z.url().default('https://api.zeffra.com'),
    ZEFFRA_AUTH_RETURN_URL: z.url().optional(),
    ZEFFRA_ENABLE_3DS: z.enum(['0', '1']).default('1'),
    ZEFFRA_MERCHANT_CODE: z.string().trim().min(1).optional(),
    ZEFFRA_NOTIFY_URL: z.url().optional(),
    ZEFFRA_PRIVATE_KEY: z.string().trim().min(1).optional(),
    ZEFFRA_PUBLIC_KEY: z.string().trim().min(1).optional(),
    ZEFFRA_WEBSITE: z.url().optional(),
  })
  .superRefine((env, context) => {
    const r2Fields = [
      env.CLOUDFLARE_ACCOUNT_ID,
      env.R2_ACCESS_KEY_ID,
      env.R2_SECRET_ACCESS_KEY,
      env.R2_CDN_BUCKET,
      env.R2_PUBLIC_URL,
    ]
    const configuredR2Fields = r2Fields.filter(Boolean).length
    if (configuredR2Fields > 0 && configuredR2Fields < r2Fields.length) {
      context.addIssue({
        code: 'custom',
        message:
          'CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_CDN_BUCKET, and R2_PUBLIC_URL must be configured together',
        path: ['R2_ACCESS_KEY_ID'],
      })
    }

    const emailConfigured = Boolean(env.EMAIL_FROM && env.RESEND_API_KEY)
    if (Boolean(env.EMAIL_FROM) !== Boolean(env.RESEND_API_KEY)) {
      context.addIssue({
        code: 'custom',
        message: 'EMAIL_FROM and RESEND_API_KEY must be configured together',
        path: ['RESEND_API_KEY'],
      })
    }
    if (env.NODE_ENV === 'production' && !emailConfigured) {
      context.addIssue({
        code: 'custom',
        message: 'EMAIL_FROM and RESEND_API_KEY are required in production',
        path: ['RESEND_API_KEY'],
      })
    }

    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
      context.addIssue({
        code: 'custom',
        message:
          'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together',
        path: ['GOOGLE_CLIENT_SECRET'],
      })
    }

    const telegramFields = [
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_BOT_USERNAME,
      env.TELEGRAM_OIDC_CLIENT_ID,
      env.TELEGRAM_OIDC_CLIENT_SECRET,
    ]
    const configuredTelegramFields = telegramFields.filter(Boolean).length
    if (
      configuredTelegramFields > 0 &&
      configuredTelegramFields < telegramFields.length
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME, TELEGRAM_OIDC_CLIENT_ID, and TELEGRAM_OIDC_CLIENT_SECRET must be configured together',
        path: ['TELEGRAM_OIDC_CLIENT_SECRET'],
      })
    }

    const zeffraFields = [
      env.ZEFFRA_MERCHANT_CODE,
      env.ZEFFRA_PRIVATE_KEY,
      env.ZEFFRA_PUBLIC_KEY,
    ]
    const configuredZeffraFields = zeffraFields.filter(Boolean).length
    if (configuredZeffraFields > 0 && configuredZeffraFields < 3) {
      context.addIssue({
        code: 'custom',
        message:
          'ZEFFRA_MERCHANT_CODE, ZEFFRA_PRIVATE_KEY, and ZEFFRA_PUBLIC_KEY must be configured together',
        path: ['ZEFFRA_MERCHANT_CODE'],
      })
    }

    const kuCoinFields = [
      env.KUCOIN_PAY_API_KEY,
      env.KUCOIN_PAY_PLATFORM_PUBLIC_KEY,
      env.KUCOIN_PAY_PRIVATE_KEY,
      env.KUCOIN_PAY_SUB_MERCHANT_ID,
    ]
    const configuredKuCoinFields = kuCoinFields.filter(Boolean).length
    if (configuredKuCoinFields > 0 && configuredKuCoinFields < 4) {
      context.addIssue({
        code: 'custom',
        message:
          'KUCOIN_PAY_API_KEY, PRIVATE_KEY, PLATFORM_PUBLIC_KEY, and SUB_MERCHANT_ID must be configured together',
        path: ['KUCOIN_PAY_API_KEY'],
      })
    }

    const raw = env.SEED_ENCRYPTION_KEYS

    if (!raw) {
      if (env.NODE_ENV === 'production') {
        context.addIssue({
          code: 'custom',
          message: 'SEED_ENCRYPTION_KEYS is required in production',
          path: ['SEED_ENCRYPTION_KEYS'],
        })
      }
      return
    }

    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      context.addIssue({
        code: 'custom',
        message: 'SEED_ENCRYPTION_KEYS must be a JSON object',
        path: ['SEED_ENCRYPTION_KEYS'],
      })
      return
    }

    const keys = seedKeyringSchema.safeParse(value)
    if (!keys.success) {
      context.addIssue({
        code: 'custom',
        message: 'SEED_ENCRYPTION_KEYS must map key IDs to 32-byte hex keys',
        path: ['SEED_ENCRYPTION_KEYS'],
      })
      return
    }

    const activeId = env.SEED_ENCRYPTION_ACTIVE_KEY_ID
    if (!activeId) {
      context.addIssue({
        code: 'custom',
        message: 'SEED_ENCRYPTION_ACTIVE_KEY_ID is required with a keyring',
        path: ['SEED_ENCRYPTION_ACTIVE_KEY_ID'],
      })
      return
    }

    if (!(activeId in keys.data)) {
      context.addIssue({
        code: 'custom',
        message: `Active seed encryption key not found: ${activeId}`,
        path: ['SEED_ENCRYPTION_ACTIVE_KEY_ID'],
      })
    }
  })
  .transform((env) => ({
    ...env,
    authProviders: {
      google:
        env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
          ? {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            }
          : null,
      siwe: {
        domain: env.SIWE_DOMAIN ?? new URL(env.BETTER_AUTH_URL).hostname,
      },
      telegram:
        env.TELEGRAM_BOT_TOKEN &&
        env.TELEGRAM_BOT_USERNAME &&
        env.TELEGRAM_OIDC_CLIENT_ID &&
        env.TELEGRAM_OIDC_CLIENT_SECRET
          ? {
              botToken: env.TELEGRAM_BOT_TOKEN,
              botUsername: env.TELEGRAM_BOT_USERNAME,
              clientId: env.TELEGRAM_OIDC_CLIENT_ID,
              clientSecret: env.TELEGRAM_OIDC_CLIENT_SECRET,
            }
          : null,
    },
    emailDelivery:
      env.RESEND_API_KEY && env.EMAIL_FROM
        ? {
            apiKey: env.RESEND_API_KEY,
            from: env.EMAIL_FROM,
            ...(env.EMAIL_TEMPLATE_DIR
              ? { templateDir: env.EMAIL_TEMPLATE_DIR }
              : {}),
          }
        : null,
    objectStorage:
      env.CLOUDFLARE_ACCOUNT_ID &&
      env.R2_ACCESS_KEY_ID &&
      env.R2_SECRET_ACCESS_KEY &&
      env.R2_CDN_BUCKET &&
      env.R2_PUBLIC_URL
        ? {
            accessKeyId: env.R2_ACCESS_KEY_ID,
            accountId: env.CLOUDFLARE_ACCOUNT_ID,
            bucket: env.R2_CDN_BUCKET,
            publicUrl: env.R2_PUBLIC_URL,
            secretAccessKey: env.R2_SECRET_ACCESS_KEY,
          }
        : null,
    seedEncryption:
      env.SEED_ENCRYPTION_KEYS && env.SEED_ENCRYPTION_ACTIVE_KEY_ID
        ? {
            activeKeyId: env.SEED_ENCRYPTION_ACTIVE_KEY_ID,
            keys: seedKeyringSchema.parse(JSON.parse(env.SEED_ENCRYPTION_KEYS)),
          }
        : null,
  }))

export type AppConfig = z.infer<typeof envSchema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = envSchema.safeParse(env)

  if (!result.success) {
    throw new Error(
      `Invalid environment configuration:\n${z.prettifyError(result.error)}`,
    )
  }

  return result.data
}
