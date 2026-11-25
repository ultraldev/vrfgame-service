import * as z from 'zod'

import { AdminPageQuery, DecimalAmount } from '../common'

export const Id = z.string().trim().min(1).max(256)
export const RoutableAmount = DecimalAmount.nullable()
export const CryptoRouteStatus = z.enum([
  'creating',
  'pending',
  'processing',
  'succeeded',
  'failed',
  'expired',
])
export const WithdrawalStatus = z.enum([
  'pending_review',
  'queued',
  'submitting',
  'submit_unconfirmed',
  'processing',
  'pending_approval',
  'succeeded',
  'failed',
  'cancelled',
])
export const FiatOrderType = z.enum(['deposit', 'payout', 'refund'])
export const FiatOrderStatus = z.enum([
  'creating',
  'pending',
  'pending_review',
  'queued',
  'submitting',
  'submit_unconfirmed',
  'processing',
  'pending_approval',
  'succeeded',
  'failed',
  'expired',
  'cancelled',
])

export const AdminPaymentProvidersQuery = z.object({
  rail: z.enum(['crypto', 'fiat']).optional(),
})

export const AdminPaymentProvider = z.object({
  code: z.string(),
  configured: z.boolean(),
  depositEnabled: z.boolean(),
  enabled: z.boolean(),
  id: z.string(),
  name: z.string(),
  rails: z.array(z.enum(['crypto', 'fiat'])),
  withdrawalEnabled: z.boolean(),
})

export const AdminPaymentProviderList = z.object({
  items: z.array(AdminPaymentProvider),
})

export const AdminPaymentProviderParams = z.object({
  providerId: Id,
})

export const AdminPaymentProviderUpdate = z
  .object({
    depositEnabled: z.boolean().optional(),
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1).max(100).optional(),
    withdrawalEnabled: z.boolean().optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminCryptoRoutesQuery = AdminPageQuery.extend({
  currency: z.string().trim().min(1).max(16).optional(),
  enabled: z.preprocess((value) => {
    if (value === 'true') {
      return true
    }
    if (value === 'false') {
      return false
    }
    return value
  }, z.boolean().optional()),
  providerId: Id.optional(),
})

export const AdminCryptoRoute = z.object({
  chain: z.string(),
  code: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  depositEnabled: z.boolean(),
  depositFeeRateBps: z.number().int(),
  enabled: z.boolean(),
  id: z.string(),
  maxDepositAmount: z.string().nullable(),
  maxWithdrawAmount: z.string().nullable(),
  minDepositAmount: z.string().nullable(),
  minWithdrawAmount: z.string().nullable(),
  payoutFeeFixed: z.string(),
  priority: z.number().int(),
  providerCode: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  reviewWithdrawAmount: z.string().nullable(),
  symbol: z.string(),
  updatedAt: z.iso.datetime(),
  withdrawalEnabled: z.boolean(),
})

export const AdminCryptoRouteList = z.object({
  items: z.array(AdminCryptoRoute),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminCryptoRouteParams = z.object({
  routeId: Id,
})

export const AdminCreateCryptoRoute = z.object({
  chain: z.string().trim().min(1).max(32),
  code: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/u),
  currency: z.string().trim().min(1).max(16),
  depositEnabled: z.boolean().default(true),
  depositFeeRateBps: z.number().int().min(0).max(10_000).default(0),
  enabled: z.boolean().default(true),
  maxDepositAmount: RoutableAmount.optional(),
  maxWithdrawAmount: RoutableAmount.optional(),
  minDepositAmount: RoutableAmount.optional(),
  minWithdrawAmount: RoutableAmount.optional(),
  payoutFeeFixed: DecimalAmount.default('0'),
  priority: z.number().int().min(0).max(10_000).default(0),
  providerId: Id,
  reviewWithdrawAmount: RoutableAmount.optional(),
  symbol: z.string().trim().min(1).max(32),
  withdrawalEnabled: z.boolean().default(false),
})

export const AdminUpdateCryptoRoute = z
  .object({
    chain: z.string().trim().min(1).max(32).optional(),
    depositEnabled: z.boolean().optional(),
    depositFeeRateBps: z.number().int().min(0).max(10_000).optional(),
    enabled: z.boolean().optional(),
    maxDepositAmount: RoutableAmount.optional(),
    maxWithdrawAmount: RoutableAmount.optional(),
    minDepositAmount: RoutableAmount.optional(),
    minWithdrawAmount: RoutableAmount.optional(),
    payoutFeeFixed: DecimalAmount.optional(),
    priority: z.number().int().min(0).max(10_000).optional(),
    providerId: Id.optional(),
    reviewWithdrawAmount: RoutableAmount.optional(),
    symbol: z.string().trim().min(1).max(32).optional(),
    withdrawalEnabled: z.boolean().optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminFiatRoutesQuery = AdminPageQuery.extend({
  currency: z.string().trim().min(1).max(16).optional(),
  enabled: z.preprocess((value) => {
    if (value === 'true') {
      return true
    }
    if (value === 'false') {
      return false
    }
    return value
  }, z.boolean().optional()),
  providerId: Id.optional(),
})

export const AdminFiatRoute = z.object({
  billingRequired: z.boolean(),
  code: z.string(),
  country: z.string().nullable(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  depositEnabled: z.boolean(),
  depositFeeFixed: z.string(),
  depositFeeRateBps: z.number().int(),
  enabled: z.boolean(),
  id: z.string(),
  maxDepositAmount: z.string().nullable(),
  maxWithdrawAmount: z.string().nullable(),
  minDepositAmount: z.string().nullable(),
  minWithdrawAmount: z.string().nullable(),
  paymentMethod: z.string(),
  payoutAccountType: z.string().nullable(),
  payoutFeeFixed: z.string(),
  payoutFeeRateBps: z.number().int(),
  priority: z.number().int(),
  providerCode: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  providerPaymentCode: z.string(),
  reviewWithdrawAmount: z.string().nullable(),
  updatedAt: z.iso.datetime(),
  withdrawalEnabled: z.boolean(),
})

export const AdminFiatRouteList = z.object({
  items: z.array(AdminFiatRoute),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminFiatRouteParams = z.object({
  routeId: Id,
})

export const AdminCreateFiatRoute = z.object({
  billingRequired: z.boolean().default(true),
  code: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/u),
  country: z.string().trim().length(2).optional(),
  currency: z.string().trim().min(1).max(16),
  depositEnabled: z.boolean().default(true),
  depositFeeFixed: DecimalAmount.default('0'),
  depositFeeRateBps: z.number().int().min(0).max(10_000).default(0),
  enabled: z.boolean().default(true),
  maxDepositAmount: RoutableAmount.optional(),
  maxWithdrawAmount: RoutableAmount.optional(),
  minDepositAmount: RoutableAmount.optional(),
  minWithdrawAmount: RoutableAmount.optional(),
  paymentMethod: z.string().trim().min(1).max(64),
  payoutAccountType: z.enum(['card', 'paypal', 'cash_app']).optional(),
  payoutFeeFixed: DecimalAmount.default('0'),
  payoutFeeRateBps: z.number().int().min(0).max(10_000).default(0),
  priority: z.number().int().min(0).max(10_000).default(0),
  providerId: Id,
  providerPaymentCode: z.string().trim().min(1).max(64),
  reviewWithdrawAmount: RoutableAmount.optional(),
  withdrawalEnabled: z.boolean().default(false),
})

export const AdminUpdateFiatRoute = z
  .object({
    billingRequired: z.boolean().optional(),
    country: z.string().trim().length(2).nullable().optional(),
    depositEnabled: z.boolean().optional(),
    depositFeeFixed: DecimalAmount.optional(),
    depositFeeRateBps: z.number().int().min(0).max(10_000).optional(),
    enabled: z.boolean().optional(),
    maxDepositAmount: RoutableAmount.optional(),
    maxWithdrawAmount: RoutableAmount.optional(),
    minDepositAmount: RoutableAmount.optional(),
    minWithdrawAmount: RoutableAmount.optional(),
    paymentMethod: z.string().trim().min(1).max(64).optional(),
    payoutAccountType: z
      .enum(['card', 'paypal', 'cash_app'])
      .nullable()
      .optional(),
    payoutFeeFixed: DecimalAmount.optional(),
    payoutFeeRateBps: z.number().int().min(0).max(10_000).optional(),
    priority: z.number().int().min(0).max(10_000).optional(),
    providerId: Id.optional(),
    providerPaymentCode: z.string().trim().min(1).max(64).optional(),
    reviewWithdrawAmount: RoutableAmount.optional(),
    withdrawalEnabled: z.boolean().optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one field is required',
    },
  )

export const AdminCashQuery = AdminPageQuery.extend({
  currency: z.string().trim().min(1).max(16).optional(),
  from: z.iso.datetime().optional(),
  providerId: Id.optional(),
  status: z.string().trim().min(1).max(32).optional(),
  to: z.iso.datetime().optional(),
  userId: z.string().trim().min(1).max(256).optional(),
})

export const AdminCryptoDeposit = z.object({
  actualAmount: z.string().nullable(),
  address: z.string().nullable(),
  chain: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  expectedAmount: z.string(),
  failureReason: z.string().nullable(),
  id: z.string(),
  platformFee: z.string(),
  providerCode: z.string(),
  providerId: z.string(),
  routeCode: z.string(),
  status: z.string(),
  symbol: z.string(),
  txHash: z.string().nullable(),
  updatedAt: z.iso.datetime(),
  userId: z.string(),
})

export const AdminCryptoDepositList = z.object({
  items: z.array(AdminCryptoDeposit),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminFiatOrder = z.object({
  amount: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  failureReason: z.string().nullable(),
  id: z.string(),
  payoutAmount: z.string().nullable(),
  providerCode: z.string(),
  providerId: z.string(),
  routeCode: z.string(),
  status: z.string(),
  type: z.enum(['deposit', 'payout', 'refund']),
  updatedAt: z.iso.datetime(),
  userFee: z.string(),
  userId: z.string(),
})

export const AdminFiatOrderList = z.object({
  items: z.array(AdminFiatOrder),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminCryptoFeeSummary = z.object({
  currency: z.string(),
  decimals: z.number().int(),
  depositPlatformFee: z.string(),
  providerFee: z.string(),
  withdrawalPlatformFee: z.string(),
})

export const AdminCryptoFeeSummaryList = z.object({
  items: z.array(AdminCryptoFeeSummary),
})

export const AdminPaymentWebhookEvent = z.object({
  eventType: z.string(),
  id: z.string(),
  processedAt: z.iso.datetime().nullable(),
  processingError: z.string().nullable(),
  processingStatus: z.string(),
  providerCode: z.string(),
  providerId: z.string(),
  receivedAt: z.iso.datetime(),
  signatureValid: z.boolean(),
})

export const AdminPaymentWebhookList = z.object({
  items: z.array(AdminPaymentWebhookEvent),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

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
export const AdminWithdrawalParams = z.object({
  withdrawalId: Id,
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
  status: WithdrawalStatus.default('pending_review'),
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

z.globalRegistry.add(AdminPaymentProvider, { id: 'AdminPaymentProvider' })
z.globalRegistry.add(AdminPaymentProviderList, {
  id: 'AdminPaymentProviderList',
})
z.globalRegistry.add(AdminCryptoRoute, { id: 'AdminCryptoRoute' })
z.globalRegistry.add(AdminCryptoRouteList, { id: 'AdminCryptoRouteList' })
z.globalRegistry.add(AdminFiatRoute, { id: 'AdminFiatRoute' })
z.globalRegistry.add(AdminFiatRouteList, { id: 'AdminFiatRouteList' })
z.globalRegistry.add(AdminCryptoDeposit, { id: 'AdminCryptoDeposit' })
z.globalRegistry.add(AdminCryptoDepositList, {
  id: 'AdminCryptoDepositList',
})
z.globalRegistry.add(AdminFiatOrder, { id: 'AdminFiatOrder' })
z.globalRegistry.add(AdminFiatOrderList, { id: 'AdminFiatOrderList' })
z.globalRegistry.add(AdminCryptoFeeSummary, {
  id: 'AdminCryptoFeeSummary',
})
z.globalRegistry.add(AdminCryptoFeeSummaryList, {
  id: 'AdminCryptoFeeSummaryList',
})
z.globalRegistry.add(AdminPaymentWebhookEvent, {
  id: 'AdminPaymentWebhookEvent',
})
z.globalRegistry.add(AdminPaymentWebhookList, {
  id: 'AdminPaymentWebhookList',
})
z.globalRegistry.add(AdminPayoutList, { id: 'AdminPayoutList' })
z.globalRegistry.add(AdminReviewResult, { id: 'AdminReviewResult' })
z.globalRegistry.add(AdminCryptoWithdrawal, {
  id: 'AdminCryptoWithdrawal',
})
z.globalRegistry.add(AdminCryptoWithdrawalList, {
  id: 'AdminCryptoWithdrawalList',
})

export const AdminPaymentWebhookQuery = AdminPageQuery.extend({
  eventType: z.enum(['deposit', 'withdrawal', 'refund']).optional(),
  processingStatus: z
    .enum(['received', 'processing', 'processed', 'ignored', 'failed'])
    .optional(),
  providerId: Id.optional(),
})
