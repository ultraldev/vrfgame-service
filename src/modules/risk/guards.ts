import type * as schema from '@/db/schema'

import { riskRejected } from './util'

export type ExclusionRow = typeof schema.userExclusion.$inferSelect

export function assertNoActiveExclusion(exclusions: ExclusionRow[]) {
  if (exclusions.some((exclusion) => exclusion.type === 'self_exclusion')) {
    throw riskRejected(
      'self_excluded',
      'Betting is blocked by a self-exclusion',
    )
  }
  if (exclusions.some((exclusion) => exclusion.type === 'cooling_off')) {
    throw riskRejected(
      'cooling_off',
      'Betting is blocked by a cooling-off period',
    )
  }
}
