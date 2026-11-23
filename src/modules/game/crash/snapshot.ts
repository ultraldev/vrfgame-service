import * as z from 'zod'

import type * as schema from '@/db/schema'

import { computeMultiplierCenti, formatMultiplier } from './engine'
import { CrashPublicSnapshot } from './schema'
import type { CrashPhase, CrashSnapshot } from './schema'

export type CrashRoundRow = typeof schema.crashRound.$inferSelect

export interface SnapshotEnvelope {
  snapshot: CrashSnapshot
  updatedAt: number
}

export const SnapshotEnvelopeSchema = z.object({
  snapshot: CrashPublicSnapshot,
  updatedAt: z.number(),
})

export function phaseOf(value: string): CrashPhase {
  if (
    value === 'pending' ||
    value === 'betting' ||
    value === 'running' ||
    value === 'crashed'
  ) {
    return value
  }
  throw new Error(`Unsupported crash phase: ${value}`)
}

export function enginePhaseOf(
  value: string,
): 'betting' | 'running' | 'crashed' {
  if (value === 'betting' || value === 'running' || value === 'crashed') {
    return value
  }
  throw new Error(`Crash round is not ready for the engine: ${value}`)
}

export function extrapolateSnapshot(
  envelope: SnapshotEnvelope,
  now = Date.now(),
): CrashSnapshot {
  const elapsed = Math.max(0, now - envelope.updatedAt)
  const snapshot = structuredClone(envelope.snapshot)
  const current = snapshot.currentRound

  current.phaseElapsedMs += elapsed
  if (current.phase === 'running') {
    current.multiplier = formatMultiplier(
      computeMultiplierCenti(current.phaseElapsedMs),
    )
  }

  if (snapshot.nextRound?.phase === 'betting') {
    snapshot.nextRound.phaseElapsedMs += elapsed
  }

  return snapshot
}

export function phaseElapsed(row: CrashRoundRow) {
  const now = Date.now()
  if (row.phase === 'running' && row.runningAt) {
    return Math.max(0, now - row.runningAt.getTime())
  }
  if (row.phase === 'crashed' && row.crashedAt) {
    return Math.max(0, now - row.crashedAt.getTime())
  }
  if (row.phase === 'betting' && row.startedAt) {
    return Math.max(0, now - row.startedAt.getTime())
  }
  return 0
}
