import { conflict } from '@/lib/domain-errors'
import {
  assertIdempotentRequest,
  hashGameBetRequest,
} from '@/modules/game/bets'

import type { HiloActionMarker, HiloBetResult } from './schema'
import { HILO_MAX_ROUNDS } from './util'
import type { HiloDirection } from './util'

export function assertSameSeed(
  betSeedId: string | null,
  consumedSeedId: string,
) {
  if (!betSeedId || betSeedId !== consumedSeedId) {
    throw conflict(
      'Server seed changed mid-game; this game can no longer be continued',
    )
  }
}

export function hiloActionRequestHash(
  type: HiloActionMarker['type'],
  betId: string,
  direction?: HiloDirection,
) {
  return hashGameBetRequest(`hilo:${type}`, {
    betId,
    ...(direction === undefined ? {} : { direction }),
  })
}

export function isHiloActionReplay(
  result: HiloBetResult,
  action: HiloActionMarker,
) {
  if (result.lastAction?.key === action.key) {
    assertIdempotentRequest(result.lastAction.requestHash, action.requestHash)
    if (result.lastAction.type !== action.type) {
      throw conflict('Idempotency key was already used for another action')
    }
    return true
  }
  if (result.processedActionKeys?.includes(action.key)) {
    throw conflict('Idempotency key was already used for an earlier action')
  }
  return false
}

export function withHiloAction(
  result: HiloBetResult,
  action: HiloActionMarker,
): HiloBetResult {
  const processedActionKeys = result.processedActionKeys ?? []
  if (processedActionKeys.length >= HILO_MAX_ROUNDS + 1) {
    throw conflict('This game has reached its action limit')
  }
  return {
    ...result,
    lastAction: action,
    processedActionKeys: [...processedActionKeys, action.key],
  }
}
