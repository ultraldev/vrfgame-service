import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  sessionMiddleware,
} from 'better-auth/api'
import { getAddress } from 'viem'
import { parseSiweMessage } from 'viem/siwe'
import { z } from 'zod'

const WALLET_ADDRESS_PATTERN = /^0[xX][a-fA-F0-9]{40}$/iu

const walletAddressInputSchema = z
  .string()
  .regex(WALLET_ADDRESS_PATTERN)
  .length(42)

interface SiwePluginOptions {
  domain: string
  verifyMessage: (args: {
    message: string
    signature: string
    address: string
    chainId: number
  }) => Promise<boolean>
}

interface WalletAddressRow {
  id: string
  userId: string
  address: string
  chainId: number
  isPrimary: boolean
}

function unauthorized(message: string, code?: string): never {
  throw APIError.fromStatus('UNAUTHORIZED', {
    code,
    message,
    status: 401,
  })
}

function walletTaken(): never {
  throw APIError.fromStatus('CONFLICT', {
    code: 'WALLET_ALREADY_LINKED_TO_ANOTHER_USER',
    message: 'This wallet is already linked to another account.',
    status: 409,
  })
}

function normalizeSiweDomain(domain: string) {
  const withoutScheme = domain
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, '')
  const pathStart = withoutScheme.indexOf('/')
  return pathStart === -1 ? withoutScheme : withoutScheme.slice(0, pathStart)
}

function getSiweOptions(
  plugins: { id?: string; options?: unknown }[] | undefined,
) {
  const plugin = plugins?.find((entry) => entry.id === 'siwe')
  const options = plugin?.options as SiwePluginOptions | undefined
  if (!options?.domain || typeof options.verifyMessage !== 'function') {
    throw APIError.fromStatus('INTERNAL_SERVER_ERROR', {
      message: 'SIWE plugin is not configured.',
      status: 500,
    })
  }
  return options
}

function parseLinkedWalletAccountId(accountId: string) {
  const separator = accountId.lastIndexOf(':')
  if (separator <= 0 || separator === accountId.length - 1) {
    return null
  }
  const address = accountId.slice(0, separator)
  const chainId = Number(accountId.slice(separator + 1))
  if (!WALLET_ADDRESS_PATTERN.test(address) || !Number.isInteger(chainId)) {
    return null
  }
  return { address: getAddress(address), chainId }
}

function parseTimestamp(value: Date | string | undefined) {
  if (!value) {
    return Number.NaN
  }
  return value instanceof Date ? value.getTime() : Date.parse(String(value))
}

async function assertValidSiweProof(args: {
  message: string
  signature: string
  walletAddress: string
  chainId: number
  nonce: string
  domain: string
  verifyMessage: SiwePluginOptions['verifyMessage']
}) {
  const parsedMessage = parseSiweMessage(args.message)
  const fieldsMatch =
    parsedMessage.nonce === args.nonce &&
    parsedMessage.address?.toLowerCase() === args.walletAddress.toLowerCase() &&
    parsedMessage.chainId === args.chainId &&
    !!parsedMessage.domain &&
    normalizeSiweDomain(parsedMessage.domain) ===
      normalizeSiweDomain(args.domain)
  if (!fieldsMatch) {
    unauthorized(
      'Unauthorized: SIWE message does not match the expected nonce, domain, address, or chain ID',
      'UNAUTHORIZED_SIWE_MESSAGE_MISMATCH',
    )
  }

  const now = Date.now()
  const expiresAt = parseTimestamp(parsedMessage.expirationTime)
  if (!Number.isNaN(expiresAt) && now >= expiresAt) {
    unauthorized(
      'Unauthorized: SIWE message has expired',
      'UNAUTHORIZED_SIWE_MESSAGE_EXPIRED',
    )
  }
  const notBefore = parseTimestamp(parsedMessage.notBefore)
  if (!Number.isNaN(notBefore) && now < notBefore) {
    unauthorized(
      'Unauthorized: SIWE message is not yet valid',
      'UNAUTHORIZED_SIWE_MESSAGE_NOT_YET_VALID',
    )
  }

  const isValid = await args.verifyMessage({
    address: args.walletAddress,
    chainId: args.chainId,
    message: args.message,
    signature: args.signature,
  })
  if (!isValid) {
    unauthorized('Unauthorized: Invalid SIWE signature')
  }
}

async function attachWalletToUser(args: {
  adapter: {
    findMany: (query: {
      model: string
      where: { field: string; operator: 'eq'; value: string | number }[]
    }) => Promise<unknown[]>
    create: (query: {
      model: string
      data: Record<string, unknown>
    }) => Promise<unknown>
  }
  internalAdapter: {
    findAccountByProviderId: (
      accountId: string,
      providerId: string,
    ) => Promise<{ userId: string } | null>
    createAccount: (data: {
      userId: string
      providerId: string
      accountId: string
      createdAt: Date
      updatedAt: Date
    }) => Promise<unknown>
  }
  userId: string
  walletAddress: string
  chainId: number
}) {
  const wallets = (await args.adapter.findMany({
    model: 'walletAddress',
    where: [
      {
        field: 'address',
        operator: 'eq',
        value: args.walletAddress,
      },
    ],
  })) as WalletAddressRow[]

  if (wallets.some((wallet) => wallet.userId !== args.userId)) {
    walletTaken()
  }

  const existingOnChain = wallets.some(
    (wallet) =>
      wallet.userId === args.userId && wallet.chainId === args.chainId,
  )
  if (!existingOnChain) {
    const userWallets = (await args.adapter.findMany({
      model: 'walletAddress',
      where: [
        {
          field: 'userId',
          operator: 'eq',
          value: args.userId,
        },
      ],
    })) as WalletAddressRow[]
    await args.adapter.create({
      data: {
        address: args.walletAddress,
        chainId: args.chainId,
        createdAt: new Date(),
        isPrimary: userWallets.length === 0,
        userId: args.userId,
      },
      model: 'walletAddress',
    })
  }

  const accountId = `${args.walletAddress}:${args.chainId}`
  const existingAccount = await args.internalAdapter.findAccountByProviderId(
    accountId,
    'siwe',
  )
  if (existingAccount && existingAccount.userId !== args.userId) {
    walletTaken()
  }
  if (!existingAccount) {
    await args.internalAdapter.createAccount({
      accountId,
      createdAt: new Date(),
      providerId: 'siwe',
      updatedAt: new Date(),
      userId: args.userId,
    })
  }
}

/**
 * Link a verified wallet to the signed-in user. `/siwe/verify` always signs in
 * (and creates a user when the address is new); this endpoint must be used
 * from account settings instead.
 */
export function siweLink() {
  return {
    endpoints: {
      linkSiweWallet: createAuthEndpoint(
        '/siwe/link',
        {
          body: z.object({
            chainId: z.number().int().positive().optional().default(1),
            message: z.string().min(1),
            signature: z.string().min(1),
            walletAddress: walletAddressInputSchema,
          }),
          method: 'POST',
          requireRequest: true,
          use: [sessionMiddleware],
        },
        async (ctx) => {
          const siweOptions = getSiweOptions(ctx.context.options.plugins)
          const walletAddress = getAddress(ctx.body.walletAddress)
          const { message, signature, chainId } = ctx.body
          const userId = ctx.context.session.user.id

          const verification =
            await ctx.context.internalAdapter.consumeVerificationValue(
              `siwe:${walletAddress}:${chainId}`,
            )
          if (!verification) {
            unauthorized(
              'Unauthorized: Invalid or expired nonce',
              'UNAUTHORIZED_INVALID_OR_EXPIRED_NONCE',
            )
          }

          await assertValidSiweProof({
            chainId,
            domain: siweOptions.domain,
            message,
            nonce: verification.value,
            signature,
            verifyMessage: siweOptions.verifyMessage,
            walletAddress,
          })

          await attachWalletToUser({
            adapter: ctx.context.adapter,
            chainId,
            internalAdapter: ctx.context.internalAdapter,
            userId,
            walletAddress,
          })

          return ctx.json({ status: true as const })
        },
      ),
    },
    hooks: {
      after: [
        {
          handler: createAuthMiddleware(async (ctx) => {
            const body = ctx.body as
              | { providerId?: string; accountId?: string }
              | undefined
            if (body?.providerId !== 'siwe') {
              return
            }
            const session = await getSessionFromCtx(ctx)
            if (!session) {
              return
            }
            try {
              if (body.accountId) {
                const parsed = parseLinkedWalletAccountId(body.accountId)
                if (!parsed) {
                  return
                }
                await ctx.context.adapter.deleteMany({
                  model: 'walletAddress',
                  where: [
                    {
                      field: 'userId',
                      operator: 'eq',
                      value: session.user.id,
                    },
                    {
                      field: 'address',
                      operator: 'eq',
                      value: parsed.address,
                    },
                    {
                      field: 'chainId',
                      operator: 'eq',
                      value: parsed.chainId,
                    },
                  ],
                })
                return
              }
              await ctx.context.adapter.deleteMany({
                model: 'walletAddress',
                where: [
                  {
                    field: 'userId',
                    operator: 'eq',
                    value: session.user.id,
                  },
                ],
              })
            } catch (error) {
              ctx.context.logger.error(
                'Failed to delete wallet address after SIWE unlink',
                error,
              )
            }
          }),
          matcher(context: { path?: string }) {
            return context.path === '/unlink-account'
          },
        },
      ],
    },
    id: 'siwe-link' as const,
  }
}
