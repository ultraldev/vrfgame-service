import * as z from 'zod'

const Role = z.enum(['user', 'admin'])
const TruthyBoolean = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true')

export const AdminUserListQuery = z.object({
  accountType: z.enum(['real', 'demo', 'test']).optional(),
  banned: TruthyBoolean.optional(),
  expired: TruthyBoolean.optional(),
  fundMode: z.enum(['real', 'virtual']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  role: Role.optional(),
  search: z.string().trim().min(1).max(100).optional(),
})

export const AdminUserParams = z.object({
  userId: z.string().trim().min(1).max(256),
})

const AdminOperatorProfileUpdate = z
  .object({
    expiresAt: z.iso.datetime().nullable().optional(),
    note: z.string().trim().min(1).max(500).nullable().optional(),
    owner: z.string().trim().min(1).max(100).optional(),
  })
  .refine(
    (input) => Object.values(input).some((value) => value !== undefined),
    {
      message: 'At least one operator field is required',
    },
  )

export const AdminUserUpdateInput = z
  .object({
    operator: AdminOperatorProfileUpdate.optional(),
    role: Role.optional(),
  })
  .refine((input) => input.operator !== undefined || input.role !== undefined, {
    message: 'At least one field is required',
  })

export const AdminOperatorAccountCreateInput = z.object({
  accountType: z.enum(['demo', 'test']),
  email: z.email(),
  expiresAt: z.iso.datetime().optional(),
  name: z.string().trim().min(1).max(100),
  note: z.string().trim().min(1).max(500),
  owner: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128),
})

export const AdminUser = z.object({
  accountType: z.string(),
  banExpires: z.iso.datetime().nullable(),
  banReason: z.string().nullable(),
  banned: z.boolean(),
  createdAt: z.iso.datetime(),
  currency: z.string().nullable(),
  email: z.string(),
  emailVerified: z.boolean(),
  fundMode: z.string(),
  id: z.string(),
  image: z.string().nullable(),
  name: z.string(),
  operatorExpiresAt: z.iso.datetime().nullable(),
  operatorNote: z.string().nullable(),
  operatorOwner: z.string().nullable(),
  role: z.string().nullable(),
  uid: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
})

export const AdminUserList = z.object({
  items: z.array(AdminUser),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminUserWallet = z.object({
  balance: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
  id: z.string(),
  lockedBalance: z.string(),
  updatedAt: z.iso.datetime(),
  userId: z.string(),
})

export const AdminUserWallets = z.object({
  items: z.array(AdminUserWallet),
})

export const AdminUserBet = z.object({
  amount: z.string(),
  createdAt: z.iso.datetime(),
  currency: z.string(),
  game: z.string(),
  id: z.string(),
  payout: z.string(),
  result: z.record(z.string(), z.unknown()),
  status: z.string(),
})

export const AdminUserBets = z.object({
  items: z.array(AdminUserBet),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
})

export const AdminUserBetsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export const AdminWageringQuery = z.object({
  currency: z.string().trim().min(1).max(16).optional(),
})

z.globalRegistry.add(AdminUser, { id: 'AdminUser' })
z.globalRegistry.add(AdminUserList, { id: 'AdminUserList' })
z.globalRegistry.add(AdminUserWallet, { id: 'AdminUserWallet' })
z.globalRegistry.add(AdminUserWallets, { id: 'AdminUserWallets' })
z.globalRegistry.add(AdminUserBet, { id: 'AdminUserBet' })
z.globalRegistry.add(AdminUserBets, { id: 'AdminUserBets' })
