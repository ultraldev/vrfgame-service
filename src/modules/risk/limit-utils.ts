import type * as schema from '@/db/schema'

import type { RiskLimitKey } from './util'

export type UserRiskLimitRow = typeof schema.userRiskLimit.$inferSelect

export function stricterLimit(rows: UserRiskLimitRow[], key: RiskLimitKey) {
  let effective: bigint | null = null
  for (const row of rows) {
    const value = row[key]
    if (value !== null && (effective === null || value < effective)) {
      effective = value
    }
  }
  return effective
}
