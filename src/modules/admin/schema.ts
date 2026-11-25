import * as z from 'zod'

export const AdminPayoutQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z
    .enum(['pending_review', 'submit_unconfirmed', 'processing', 'failed'])
    .default('pending_review'),
})

export const AdminPayoutList = z.object({
  items: z.array(
    z.object({
      amount: z.string(),
      createdAt: z.iso.datetime(),
      currency: z.string(),
      failureReason: z.string().nullable(),
      id: z.string(),
      routeCode: z.string(),
      status: z.string(),
      updatedAt: z.iso.datetime(),
      userId: z.string(),
    }),
  ),
})

export const AdminOrderParams = z.object({
  orderId: z.string().trim().min(1).max(256),
})

export const AdminReviewDecision = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
})

export const AdminReviewResult = z.object({
  id: z.string(),
  reason: z.string().nullable(),
  status: z.string(),
})

export const AdminCryptoWithdrawalQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z
    .enum([
      'pending_review',
      'submit_unconfirmed',
      'processing',
      'pending_approval',
      'failed',
    ])
    .default('pending_review'),
})

export const AdminCryptoWithdrawal = z.object({
  amount: z.string(),
  chain: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  failureReason: z.string().nullable(),
  id: z.string(),
  status: z.string(),
  symbol: z.string(),
  toAddress: z.string(),
  updatedAt: z.iso.datetime(),
  userId: z.string(),
})

export const AdminCryptoWithdrawalList = z.object({
  items: z.array(AdminCryptoWithdrawal),
})

export const AdminCryptoWithdrawalParams = z.object({
  withdrawalId: z.string().trim().min(1).max(256),
})

export const AdminRiskEventQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  status: z
    .enum(['open', 'reviewing', 'dismissed', 'actioned'])
    .default('open'),
})

export const AdminRiskEvent = z.object({
  createdAt: z.iso.datetime(),
  details: z.record(z.string(), z.unknown()).nullable(),
  detector: z.string(),
  id: z.string(),
  referenceId: z.string().nullable(),
  referenceType: z.string().nullable(),
  severity: z.string(),
  status: z.string(),
  type: z.string(),
  userId: z.string().nullable(),
})

export const AdminRiskEventList = z.object({
  items: z.array(AdminRiskEvent),
})

export const AdminRiskEventParams = z.object({
  eventId: z.string().trim().min(1).max(256),
})

export const AdminRiskEventResolution = z.object({
  action: z.enum(['dismiss', 'resolve']),
  reason: z.string().trim().min(1).max(500).optional(),
})

export const AdminCrateQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.enum(['draft', 'published', 'archived']).optional(),
})

export const AdminCrate = z.object({
  id: z.string(),
  name: z.string(),
  publishedAt: z.iso.datetime().nullable(),
  slug: z.string(),
  status: z.string(),
  updatedAt: z.iso.datetime(),
  version: z.number().int(),
})

export const AdminCrateList = z.object({
  items: z.array(AdminCrate),
})

export const AdminCrateParams = z.object({
  caseId: z.string().trim().min(1).max(256),
})

export const AdminCrateStatusInput = z.object({
  status: z.enum(['draft', 'published', 'archived']),
})

z.globalRegistry.add(AdminPayoutList, { id: 'AdminPayoutList' })
z.globalRegistry.add(AdminReviewResult, { id: 'AdminReviewResult' })
z.globalRegistry.add(AdminCryptoWithdrawalList, {
  id: 'AdminCryptoWithdrawalList',
})
z.globalRegistry.add(AdminCryptoWithdrawal, {
  id: 'AdminCryptoWithdrawal',
})
z.globalRegistry.add(AdminRiskEventList, { id: 'AdminRiskEventList' })
z.globalRegistry.add(AdminRiskEvent, { id: 'AdminRiskEvent' })
z.globalRegistry.add(AdminCrateList, { id: 'AdminCrateList' })
z.globalRegistry.add(AdminCrate, { id: 'AdminCrate' })
