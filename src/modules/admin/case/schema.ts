import * as z from 'zod'

import { AdminPageQuery, DecimalAmount } from '../common'

const Id = z.string().trim().min(1).max(256)
export const CrateStatus = z.enum(['draft', 'published', 'archived'])
export const CrateTag = z.enum(['new', 'hot'])
const Rarity = z.enum(['common', 'uncommon', 'rare', 'legendary'])
export const DEFAULT_RTP_CEILING_BPS = 8500

const Slug = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)

export const AdminCasesQuery = AdminPageQuery.extend({
  search: z.string().trim().min(1).max(100).optional(),
  status: CrateStatus.optional(),
  tag: CrateTag.optional(),
})

export const AdminCratePrice = z.object({
  currency: z.string(),
  decimals: z.number().int(),
  price: z.string(),
})

export const AdminCrateItem = z.object({
  id: z.string(),
  imageUrl: z.string().nullable(),
  name: z.string(),
  payout: z.string(),
  rarity: Rarity,
  slug: z.string(),
  sortOrder: z.number().int(),
  weight: z.number().int(),
})

export const AdminCrateRevision = z.object({
  createdAt: z.iso.datetime(),
  id: z.string(),
  items: z.array(AdminCrateItem),
  rtpBps: z.number().int(),
  version: z.number().int(),
})

export const AdminCase = z.object({
  baseCurrency: z.string().nullable(),
  coverUrl: z.string().nullable(),
  createdAt: z.iso.datetime(),
  currentRevision: AdminCrateRevision.nullable(),
  id: z.string(),
  name: z.string(),
  prices: z.array(AdminCratePrice),
  publishedAt: z.iso.datetime().nullable(),
  rtpCeilingBps: z.number().int().nullable(),
  slug: z.string(),
  sortOrder: z.number().int(),
  status: CrateStatus,
  tag: CrateTag.nullable(),
  updatedAt: z.iso.datetime(),
  version: z.number().int(),
})

export const AdminCaseList = z.object({
  items: z.array(AdminCase),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminCaseParams = z.object({
  caseId: Id,
})

export const AdminCasePriceParams = AdminCaseParams.extend({
  currencyCode: z.string().trim().min(2).max(10),
})

export const AdminCrateItemInput = z
  .object({
    id: Id.optional(),
    imageUploadId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(128),
    payout: DecimalAmount,
    rarity: Rarity,
    slug: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    sortOrder: z.number().int().default(0),
    weight: z.number().int().min(1).max(1_000_000),
  })
  .strict()

export const AdminCratePriceInput = z.object({
  currency: z.string().trim().min(2).max(10),
  price: DecimalAmount,
})

export const AdminCreateCase = z
  .object({
    baseCurrency: z.string().trim().min(2).max(10),
    coverUploadId: z.uuid().nullable().optional(),
    items: z.array(AdminCrateItemInput).min(2).max(256),
    name: z.string().trim().min(1).max(128),
    prices: z.array(AdminCratePriceInput).min(1).max(20),
    rtpCeilingBps: z.number().int().min(1).max(9999).optional(),
    slug: Slug,
    sortOrder: z.number().int().default(0),
    tag: CrateTag.nullable().optional(),
  })
  .strict()

export const AdminCloneCase = z
  .object({
    sourceCaseId: z.uuid(),
  })
  .strict()

export const AdminCreateCaseRequest = z.union([AdminCreateCase, AdminCloneCase])

export const AdminUpdateCase = z
  .object({
    coverUploadId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(128).optional(),
    rtpCeilingBps: z.number().int().min(1).max(9999).nullable().optional(),
    sortOrder: z.number().int().optional(),
    status: CrateStatus.optional(),
    tag: CrateTag.nullable().optional(),
  })
  .strict()
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminCreateCaseRevision = z.object({
  items: z.array(AdminCrateItemInput).min(2).max(256),
  rtpBps: z.number().int().min(1).max(9999),
})

export const AdminCasePriceUpdate = z.object({
  price: DecimalAmount,
})

z.globalRegistry.add(AdminCratePrice, { id: 'AdminCratePrice' })
z.globalRegistry.add(AdminCrateItem, { id: 'AdminCrateItem' })
z.globalRegistry.add(AdminCrateRevision, { id: 'AdminCrateRevision' })
z.globalRegistry.add(AdminCase, { id: 'AdminCase' })
z.globalRegistry.add(AdminCaseList, { id: 'AdminCaseList' })

export const AdminCaseRevisionList = z.object({
  items: z.array(AdminCrateRevision),
})
z.globalRegistry.add(AdminCaseRevisionList, {
  id: 'AdminCaseRevisionList',
})
