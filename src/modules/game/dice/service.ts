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
import { getSeedById, roll } from '@/modules/game/fairness'
import {
  clampRtpBps,
  DEFAULT_GAME_RTP_BPS,
  rtpBpsToHouseEdgeBps,
} from '@/modules/game/rtp'
import { getActiveGame } from '@/modules/game/service'
import {
  gameBetResponseBase,
  gameSeedOperations,
  listGameBets,
  revealVerification,
} from '@/modules/game/single-shot'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { DiceBetResultSchema } from './schema'
import type {
  DiceBetRequest,
  DiceBetResponse,
  DiceHistoryFilters,
} from './schema'
import { calculateDiceOutcome, calculateDicePayout, formatRoll } from './util'

const DICE_SLUG = 'dice'

interface DiceBetInput extends DiceBetRequest {
  idempotencyKey: string
}

const diceSeeds = gameSeedOperations(DICE_SLUG, 'Dice')

function betResponse(
  bet: typeof schema.gameBet.$inferSelect,
  decimals: number,
  balanceAfter?: bigint,
): DiceBetResponse {
  const result = parseStored(
    DiceBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  return {
    ...gameBetResponseBase(bet, decimals, balanceAfter, 'dice'),
    direction: result.direction,
    outcomeMatched: result.outcomeMatched,
    roll: formatRoll(result.roll),
    target: result.target,
  }
}

export function getDiceActiveSeed(db: Db, config: AppConfig, userId: string) {
  return diceSeeds.active(db, config, userId)
}

export function rotateDiceSeed(db: Db, config: AppConfig, userId: string) {
  return diceSeeds.rotate(db, config, userId)
}

export async function placeDiceBet(
  db: Db,
  config: AppConfig,
  userId: string,
  input: DiceBetInput,
) {
  const [game, active] = await Promise.all([
    getActiveGame(db, DICE_SLUG, 'Dice'),
    findCurrency(db, input.currency),
  ])
  const amount = parseAmount(input.amount, active.decimals)
  const requestHash = hashGameBetRequest(DICE_SLUG, {
    amount,
    clientSeed: input.clientSeed,
    currency: active.code,
    direction: input.direction,
    target: input.target,
  })
  const settlement = await placeSingleShotBet({
    active,
    amount,
    clientSeed: input.clientSeed,
    config,
    createResult: (seed) => {
      const outcomeRoll = roll(seed.serverSeed, input.clientSeed, seed.nonce)
      const outcomeMatched = calculateDiceOutcome(
        input.direction,
        input.target,
        outcomeRoll,
      )
      const rtpBps = clampRtpBps(game.rtp ?? DEFAULT_GAME_RTP_BPS)
      const houseEdgeBps = BigInt(rtpBpsToHouseEdgeBps(rtpBps))
      const payout = outcomeMatched
        ? calculateDicePayout(
            amount,
            input.direction,
            input.target,
            houseEdgeBps,
          )
        : 0n

      return {
        payout,
        result: {
          direction: input.direction,
          outcomeMatched,
          roll: outcomeRoll,
          target: input.target,
        },
      }
    },
    db,
    game,
    gameSlug: DICE_SLUG,
    idempotencyKey: input.idempotencyKey,
    referenceTypes: {
      bet: WALLET_REFERENCES.diceBet,
      payout: WALLET_REFERENCES.dicePayout,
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

export async function listDiceBets(
  db: Db,
  userId: string,
  query: DiceHistoryFilters,
) {
  const game = await getActiveGame(db, DICE_SLUG, 'Dice')
  return listGameBets(db, userId, game.id, query, betResponse)
}

export async function verifyDiceBet(
  db: Db,
  config: AppConfig,
  userId: string,
  betId: string,
) {
  const game = await getActiveGame(db, DICE_SLUG, 'Dice')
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
    DiceBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  const seed = await getSeedById(db, bet.seedId)
  const expectedRoll = roll(
    decryptSeed(seed.serverSeed, config),
    bet.clientSeed,
    bet.nonce,
    bet.fairnessAlgorithmVersion,
  )
  const valid = expectedRoll === result.roll
  const base = {
    betId: bet.id,
    clientSeed: bet.clientSeed,
    expectedRoll: formatRoll(expectedRoll),
    nonce: bet.nonce,
    roll: formatRoll(result.roll),
    serverSeedHash: seed.serverSeedHash,
    valid,
  }

  return revealVerification(seed, config, base)
}
