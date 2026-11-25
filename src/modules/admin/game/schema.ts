import * as z from 'zod'

import { GAME_CATEGORIES } from '@/modules/game/util'

import { AdminPageQuery, DecimalAmount } from '../common'

const Id = z.string().trim().min(1).max(256)
export const GameStatus = z.enum(['active', 'inactive', 'maintenance'])
export const LaunchType = z.enum(['internal', 'iframe', 'redirect', 'api'])
export const AssetType = z.enum(['icon', 'thumbnail', 'banner', 'background'])
export const CurrencyType = z.enum(['crypto', 'fiat'])
const Slug = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
const Code = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/u)

export const AdminCurrency = z.object({
  bettingEnabled: z.boolean(),
  code: z.string(),
  decimals: z.number().int(),
  enabled: z.boolean(),
  locale: z.string(),
  symbol: z.string(),
  type: CurrencyType,
  walletEnabled: z.boolean(),
})

export const AdminCurrencies = z.object({
  items: z.array(AdminCurrency),
})

export const AdminCurrencyParams = z.object({
  currencyCode: z.string().trim().min(2).max(10),
})

export const AdminCurrencyUpdate = z
  .object({
    bettingEnabled: z.boolean().optional(),
    enabled: z.boolean().optional(),
    walletEnabled: z.boolean().optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminGameProvidersQuery = AdminPageQuery.extend({
  search: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['active', 'inactive']).optional(),
})

export const AdminGameProvider = z.object({
  code: z.string(),
  config: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.iso.datetime(),
  gameCount: z.number().int().nonnegative(),
  id: z.string(),
  name: z.string(),
  status: z.string(),
  updatedAt: z.iso.datetime(),
})

export const AdminGameProviderList = z.object({
  items: z.array(AdminGameProvider),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminGameProviderParams = z.object({
  providerId: Id,
})

export const AdminCreateGameProvider = z.object({
  code: Code,
  config: z.record(z.string(), z.unknown()).nullable().optional(),
  name: z.string().trim().min(1).max(100),
  status: z.enum(['active', 'inactive']).default('active'),
})

export const AdminUpdateGameProvider = z
  .object({
    config: z.record(z.string(), z.unknown()).nullable().optional(),
    name: z.string().trim().min(1).max(100).optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminGamesQuery = AdminPageQuery.extend({
  category: z.enum(GAME_CATEGORIES).optional(),
  isFeatured: z.boolean().optional(),
  isHot: z.boolean().optional(),
  isNew: z.boolean().optional(),
  providerId: z.string().trim().min(1).max(128).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  status: GameStatus.optional(),
})

export const AdminGameAsset = z.object({
  createdAt: z.iso.datetime(),
  gameId: z.string(),
  id: z.string(),
  locale: z.string(),
  sortOrder: z.number().int(),
  type: AssetType,
  url: z.string(),
})

export const AdminGameRiskLimit = z.object({
  currency: z.string(),
  decimals: z.number().int(),
  enabled: z.boolean(),
  gameId: z.string(),
  maxBet: z.string(),
  maxPayout: z.string().nullable(),
  minBet: z.string(),
  updatedAt: z.iso.datetime(),
})

export const AdminGame = z.object({
  assets: z.array(AdminGameAsset),
  category: z.string(),
  config: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.iso.datetime(),
  id: z.string(),
  isFeatured: z.boolean(),
  isHot: z.boolean(),
  isNew: z.boolean(),
  launchType: z.string(),
  name: z.string(),
  providerGameId: z.string().nullable(),
  providerId: z.string().nullable(),
  riskLimits: z.array(AdminGameRiskLimit),
  rtpBps: z.number().int().nullable(),
  slug: z.string(),
  sortOrder: z.number().int(),
  status: z.string(),
  subcategory: z.string().nullable(),
  tags: z.array(z.string()),
  updatedAt: z.iso.datetime(),
  volatility: z.string().nullable(),
})

export const AdminGameList = z.object({
  items: z.array(AdminGame),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminGameParams = z.object({
  gameId: Id,
})

export const AdminCreateGame = z.object({
  category: z.enum(GAME_CATEGORIES),
  config: z.record(z.string(), z.unknown()).nullable().optional(),
  isFeatured: z.boolean().default(false),
  isHot: z.boolean().default(false),
  isNew: z.boolean().default(false),
  launchType: LaunchType,
  name: z.string().trim().min(1).max(120),
  providerGameId: z.string().trim().min(1).max(128).nullable().optional(),
  providerId: Id.nullable().optional(),
  rtpBps: z.number().int().min(0).max(100_000).nullable().optional(),
  slug: Slug,
  sortOrder: z.number().int().default(0),
  status: GameStatus.default('active'),
  subcategory: z.string().trim().min(1).max(64).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
  volatility: z.string().trim().min(1).max(32).nullable().optional(),
})

export const AdminUpdateGame = z
  .object({
    category: z.enum(GAME_CATEGORIES).optional(),
    config: z.record(z.string(), z.unknown()).nullable().optional(),
    isFeatured: z.boolean().optional(),
    isHot: z.boolean().optional(),
    isNew: z.boolean().optional(),
    launchType: LaunchType.optional(),
    name: z.string().trim().min(1).max(120).optional(),
    providerGameId: z.string().trim().min(1).max(128).nullable().optional(),
    providerId: Id.nullable().optional(),
    rtpBps: z.number().int().min(0).max(100_000).nullable().optional(),
    slug: Slug.optional(),
    sortOrder: z.number().int().optional(),
    status: GameStatus.optional(),
    subcategory: z.string().trim().min(1).max(64).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
    volatility: z.string().trim().min(1).max(32).nullable().optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminGameAssetParams = AdminGameParams.extend({
  assetId: Id,
})

export const AdminCreateGameAsset = z
  .object({
    locale: z.string().trim().min(2).max(16).default('en'),
    sortOrder: z.number().int().default(0),
    type: AssetType,
    uploadId: z.uuid(),
  })
  .strict()

export const AdminUpdateGameAsset = z
  .object({
    locale: z.string().trim().min(2).max(16).optional(),
    sortOrder: z.number().int().optional(),
    type: AssetType.optional(),
    uploadId: z.uuid().optional(),
  })
  .strict()
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    { message: 'At least one field is required' },
  )

export const AdminGameLimitParams = AdminGameParams.extend({
  currencyCode: z.string().trim().min(2).max(10),
})

export const AdminUpsertGameLimit = z.object({
  enabled: z.boolean().default(true),
  maxBet: DecimalAmount,
  maxPayout: DecimalAmount.nullable().optional(),
  minBet: DecimalAmount,
})

z.globalRegistry.add(AdminCurrency, { id: 'AdminCurrency' })
z.globalRegistry.add(AdminCurrencies, { id: 'AdminCurrencies' })
z.globalRegistry.add(AdminGameProvider, { id: 'AdminGameProvider' })
z.globalRegistry.add(AdminGameProviderList, {
  id: 'AdminGameProviderList',
})
z.globalRegistry.add(AdminGameAsset, { id: 'AdminGameAsset' })
z.globalRegistry.add(AdminGameRiskLimit, { id: 'AdminGameRiskLimit' })
z.globalRegistry.add(AdminGame, { id: 'AdminGame' })
z.globalRegistry.add(AdminGameList, { id: 'AdminGameList' })
