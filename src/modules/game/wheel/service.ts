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

import { WheelBetResultSchema } from './schema'
import type {
  WheelBetRequest,
  WheelBetResponse,
  WheelHistoryFilters,
} from './schema'
import {
  calculateWheelPayout,
  generateWheelSegment,
  getWheelMultiplierCenti,
} from './util'

const WHEEL_SLUG = 'wheel'

interface WheelBetInput extends WheelBetRequest {
  idempotencyKey: string
}

const wheelSeeds = gameSeedOperations(WHEEL_SLUG, 'Wheel')

function betResponse(
  bet: typeof schema.gameBet.$inferSelect,
  decimals: number,
  balanceAfter?: bigint,
): WheelBetResponse {
  const result = parseStored(
    WheelBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  return {
    ...gameBetResponseBase(bet, decimals, balanceAfter, 'wheel'),
    risk: result.risk,
    segmentIndex: result.segmentIndex,
    segments: result.segments,
    ...multiplierDetails(bet.amount, bet.payout, result.multiplierCenti),
  }
}

export function getWheelActiveSeed(db: Db, config: AppConfig, userId: string) {
  return wheelSeeds.active(db, config, userId)
}

export function rotateWheelSeed(db: Db, config: AppConfig, userId: string) {
  return wheelSeeds.rotate(db, config, userId)
}

export async function placeWheelBet(
  db: Db,
  config: AppConfig,
  userId: string,
  input: WheelBetInput,
) {
  const [game, active] = await Promise.all([
    getActiveGame(db, WHEEL_SLUG, 'Wheel'),
    findCurrency(db, input.currency),
  ])
  const amount = parseAmount(input.amount, active.decimals)
  const requestHash = hashGameBetRequest(WHEEL_SLUG, {
    amount,
    clientSeed: input.clientSeed,
    currency: active.code,
    risk: input.risk,
    segments: input.segments,
  })
  const settlement = await placeSingleShotBet({
    active,
    amount,
    clientSeed: input.clientSeed,
    config,
    createResult: (seed) => {
      const segmentIndex = generateWheelSegment(
        seed.serverSeed,
        input.clientSeed,
        seed.nonce,
        input.segments,
      )
      const multiplierCenti = getWheelMultiplierCenti(
        input.segments,
        input.risk,
        segmentIndex,
        clampRtpBps(game.rtp ?? DEFAULT_GAME_RTP_BPS),
      )

      return {
        payout: calculateWheelPayout(amount, multiplierCenti),
        result: {
          multiplierCenti,
          risk: input.risk,
          segmentIndex,
          segments: input.segments,
        },
      }
    },
    db,
    game,
    gameSlug: WHEEL_SLUG,
    idempotencyKey: input.idempotencyKey,
    referenceTypes: {
      bet: WALLET_REFERENCES.wheelBet,
      payout: WALLET_REFERENCES.wheelPayout,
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

export async function listWheelBets(
  db: Db,
  userId: string,
  query: WheelHistoryFilters,
) {
  const game = await getActiveGame(db, WHEEL_SLUG, 'Wheel')
  return listGameBets(db, userId, game.id, query, betResponse)
}

export async function verifyWheelBet(
  db: Db,
  config: AppConfig,
  userId: string,
  betId: string,
) {
  const game = await getActiveGame(db, WHEEL_SLUG, 'Wheel')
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
    WheelBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  const seed = await getSeedById(db, bet.seedId)
  const expectedSegmentIndex = generateWheelSegment(
    decryptSeed(seed.serverSeed, config),
    bet.clientSeed,
    bet.nonce,
    result.segments,
    bet.fairnessAlgorithmVersion,
  )
  const base = {
    betId: bet.id,
    clientSeed: bet.clientSeed,
    expectedSegmentIndex,
    nonce: bet.nonce,
    risk: result.risk,
    segmentIndex: result.segmentIndex,
    segments: result.segments,
    serverSeedHash: seed.serverSeedHash,
    valid: expectedSegmentIndex === result.segmentIndex,
  }

  return revealVerification(seed, config, base)
}
