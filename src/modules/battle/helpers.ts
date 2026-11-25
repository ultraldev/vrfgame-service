import { createHash } from 'node:crypto'

import { hashGameBetRequest } from '@/modules/game/bets'

import type { CreateBattleRequest } from './schema'
import { BATTLE_PRODUCT } from './util'

export function battleRequestHash(
  input: CreateBattleRequest,
  currency: string,
) {
  return hashGameBetRequest('case_battle', {
    clientSeed: input.clientSeed ?? '',
    crateSlugs: input.crateSlugs.join(','),
    currency,
    fillWithBots: input.fillWithBots ? 'true' : 'false',
    group: input.group ? 'true' : 'false',
    mode: input.mode,
    slotCount: input.slotCount,
    teamSize: input.group ? (input.teamSize ?? 0) : 0,
    visibility: input.visibility,
  })
}

export function riskContext(input: {
  battleId: string
  currency: string
  playerId: string
  userId: string
  amount: bigint
}) {
  return {
    amount: input.amount,
    currency: input.currency,
    game: BATTLE_PRODUCT,
    idempotencyKey: `battle:${input.battleId}:seat:${input.playerId}`,
    userId: input.userId,
  }
}

export function hashServerSeed(serverSeed: string) {
  return createHash('sha256').update(serverSeed).digest('hex')
}
