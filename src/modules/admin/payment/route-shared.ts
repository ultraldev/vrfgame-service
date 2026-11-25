import { eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { domainError } from '@/lib/domain-errors'

import { optionalAmount } from './format'

export async function providerRow(db: Db, providerId: string) {
  const provider = await db.query.paymentProvider.findFirst({
    where: eq(schema.paymentProvider.id, providerId),
  })
  if (!provider) {
    throw domainError(404, 'Payment provider not found')
  }
  return provider
}

export function assertRouteBounds(values: {
  minDepositAmount: bigint | null
  maxDepositAmount: bigint | null
  minWithdrawAmount: bigint | null
  maxWithdrawAmount: bigint | null
  reviewWithdrawAmount: bigint | null
}) {
  if (
    values.minDepositAmount !== null &&
    values.maxDepositAmount !== null &&
    values.minDepositAmount > values.maxDepositAmount
  ) {
    throw domainError(400, 'Invalid deposit amount range')
  }
  if (
    values.minWithdrawAmount !== null &&
    values.maxWithdrawAmount !== null &&
    values.minWithdrawAmount > values.maxWithdrawAmount
  ) {
    throw domainError(400, 'Invalid withdrawal amount range')
  }
}

export function mergedAmount(
  value: string | null | undefined,
  existing: bigint | null,
  decimals: number,
) {
  return value === undefined ? existing : optionalAmount(value, decimals)
}

export function routeBounds(
  input: {
    maxDepositAmount?: string | null
    maxWithdrawAmount?: string | null
    minDepositAmount?: string | null
    minWithdrawAmount?: string | null
    reviewWithdrawAmount?: string | null
  },
  existing: {
    maxDepositAmount: bigint | null
    maxWithdrawAmount: bigint | null
    minDepositAmount: bigint | null
    minWithdrawAmount: bigint | null
    reviewWithdrawAmount: bigint | null
  },
  decimals: number,
) {
  return {
    maxDepositAmount:
      mergedAmount(
        input.maxDepositAmount,
        existing.maxDepositAmount,
        decimals,
      ) ?? null,
    maxWithdrawAmount:
      mergedAmount(
        input.maxWithdrawAmount,
        existing.maxWithdrawAmount,
        decimals,
      ) ?? null,
    minDepositAmount:
      mergedAmount(
        input.minDepositAmount,
        existing.minDepositAmount,
        decimals,
      ) ?? null,
    minWithdrawAmount:
      mergedAmount(
        input.minWithdrawAmount,
        existing.minWithdrawAmount,
        decimals,
      ) ?? null,
    reviewWithdrawAmount:
      mergedAmount(
        input.reviewWithdrawAmount,
        existing.reviewWithdrawAmount,
        decimals,
      ) ?? null,
  }
}

export function assertProviderCapabilities(
  provider: typeof schema.paymentProvider.$inferSelect,
  depositEnabled: boolean,
  withdrawalEnabled: boolean,
) {
  if (depositEnabled && !provider.depositEnabled) {
    throw domainError(400, 'Deposits are disabled for this payment provider')
  }
  if (withdrawalEnabled && !provider.withdrawalEnabled) {
    throw domainError(400, 'Withdrawals are disabled for this payment provider')
  }
}
