import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { notFound } from '@/lib/domain-errors'
import { parseAmount } from '@/lib/money'
import { decryptSeed } from '@/lib/seed-cipher'
import { parseStored } from '@/lib/stored'
import { hashGameBetRequest, placeSingleShotBet } from '@/modules/game/bets'
import { getSeedById } from '@/modules/game/fairness'
import { clampRtpBps, DEFAULT_GAME_RTP_BPS } from '@/modules/game/rtp'
import { getActiveGame } from '@/modules/game/service'
import {
  gameBetResponseBase,
  gameSeedOperations,
  listGameBets,
  revealVerification,
} from '@/modules/game/single-shot'
import { multiplierDetails } from '@/modules/game/util'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { PlinkoBetResultSchema } from './schema'
import type {
  PlinkoBetRequest,
  PlinkoBetResponse,
  PlinkoHistoryFilters,
} from './schema'
import {
  calculatePlinkoPayout,
  generatePlinkoPath,
  getPlinkoMultiplierCenti,
  plinkoSlotIndex,
} from './util'

const PLINKO_SLUG = 'plinko'

interface PlinkoBetInput extends PlinkoBetRequest {
  idempotencyKey: string
}

const plinkoSeeds = gameSeedOperations(PLINKO_SLUG, 'Plinko')

function betResponse(
  bet: typeof schema.gameBet.$inferSelect,
  decimals: number,
  balanceAfter?: bigint,
): PlinkoBetResponse {
  const result = parseStored(
    PlinkoBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  return {
    ...gameBetResponseBase(bet, decimals, balanceAfter, 'plinko'),
    path: result.path,
    risk: result.risk,
    rows: result.rows,
    slotIndex: result.slotIndex,
    ...multiplierDetails(bet.amount, bet.payout, result.multiplierCenti),
  }
}

export function getPlinkoActiveSeed(db: Db, config: AppConfig, userId: string) {
  return plinkoSeeds.active(db, config, userId)
}

export function rotatePlinkoSeed(db: Db, config: AppConfig, userId: string) {
  return plinkoSeeds.rotate(db, config, userId)
}

export async function placePlinkoBet(
  db: Db,
  config: AppConfig,
  userId: string,
  input: PlinkoBetInput,
) {
  const [game, active] = await Promise.all([
    getActiveGame(db, PLINKO_SLUG, 'Plinko'),
    findCurrency(db, input.currency),
  ])
  const amount = parseAmount(input.amount, active.decimals)
  const requestHash = hashGameBetRequest(PLINKO_SLUG, {
    amount,
    clientSeed: input.clientSeed,
    currency: active.code,
    risk: input.risk,
    rows: input.rows,
  })
  const settlement = await placeSingleShotBet({
    active,
    amount,
    clientSeed: input.clientSeed,
    config,
    createResult: (seed) => {
      const path = generatePlinkoPath(
        seed.serverSeed,
        input.clientSeed,
        seed.nonce,
        input.rows,
      )
      const slotIndex = plinkoSlotIndex(path)
      const multiplierCenti = getPlinkoMultiplierCenti(
        input.rows,
        input.risk,
        slotIndex,
        clampRtpBps(game.rtp ?? DEFAULT_GAME_RTP_BPS),
      )

      return {
        payout: calculatePlinkoPayout(amount, multiplierCenti),
        result: {
          multiplierCenti,
          path,
          risk: input.risk,
          rows: input.rows,
          slotIndex,
        },
      }
    },
    db,
    game,
    gameSlug: PLINKO_SLUG,
    idempotencyKey: input.idempotencyKey,
    referenceTypes: {
      bet: WALLET_REFERENCES.plinkoBet,
      payout: WALLET_REFERENCES.plinkoPayout,
    },
    requestHash,
    userId,
  })

  return betResponse(
    settlement.bet,
    active.decimals,
    settlement.balanceAfter ?? undefined,
  )
}

export async function listPlinkoBets(
  db: Db,
  userId: string,
  query: PlinkoHistoryFilters,
) {
  const game = await getActiveGame(db, PLINKO_SLUG, 'Plinko')
  return listGameBets(db, userId, game.id, query, betResponse)
}

export async function verifyPlinkoBet(
  db: Db,
  config: AppConfig,
  userId: string,
  betId: string,
) {
  const game = await getActiveGame(db, PLINKO_SLUG, 'Plinko')
  const bet = await db.query.gameBet.findFirst({
    where: and(
      eq(schema.gameBet.id, betId),
      eq(schema.gameBet.userId, userId),
      eq(schema.gameBet.gameId, game.id),
    ),
  })
  if (!bet) {
    throw notFound('Bet not found')
  }

  const result = parseStored(
    PlinkoBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  const seed = await getSeedById(db, bet.seedId)
  const expectedPath = generatePlinkoPath(
    decryptSeed(seed.serverSeed, config),
    bet.clientSeed,
    bet.nonce,
    result.rows,
  )
  const expectedSlotIndex = plinkoSlotIndex(expectedPath)
  const base = {
    betId: bet.id,
    clientSeed: bet.clientSeed,
    expectedPath,
    expectedSlotIndex,
    nonce: bet.nonce,
    path: result.path,
    serverSeedHash: seed.serverSeedHash,
    slotIndex: result.slotIndex,
    valid:
      expectedPath.join('') === result.path.join('') &&
      expectedSlotIndex === result.slotIndex,
  }

  return revealVerification(seed, config, base)
}
