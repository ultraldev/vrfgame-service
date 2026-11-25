import { formatAmount, parseAmount } from '@/lib/money'

export function optionalAmount(
  value: string | null | undefined,
  decimals: number,
) {
  return value === undefined || value === null
    ? value
    : parseAmount(value, decimals)
}

export function formatOptional(value: bigint | null, decimals: number) {
  return value === null ? null : formatAmount(value, decimals)
}
