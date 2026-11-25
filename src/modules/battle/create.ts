import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { badRequest } from '@/lib/domain-errors'
import { findErrorCode } from '@/lib/errors'
import { getCrateContext } from '@/modules/case/service'
import { assertIdempotentRequest } from '@/modules/game/bets'
import {
  assertBetAmount,
  assertBettingCurrency,
  getDefaultBetLimits,
} from '@/modules/game/limits'
import {
  assertBetAllowedInTransaction,
  recordBetRejected,
} from '@/modules/risk/service'
import { isRiskRejection } from '@/modules/risk/util'
import { ensureWallet } from '@/modules/wallet/service'

import { lockAndDraw } from './draw'
import { debitPlayer, insertPlayer } from './funding'
import { assertBattleMode, assertBattleVisibility } from './guards'
import { battleRequestHash, riskContext } from './helpers'
import { fillBattleBots } from './players'
import { getBattle, loadSettings } from './queries'
import type { CreateBattleRequest } from './schema'
import { battleInviteToken, battlePlayerSeed } from './util'
import type { BattleSettings } from './util'

type CaseBattleCaseEntry =
  (typeof schema.caseBattle.$inferSelect)['cases'][number]

function findByIdempotency(db: Db, userId: string, idempotencyKey: string) {
  return db.query.caseBattle.findFirst({
    where: and(
      eq(schema.caseBattle.createdByUserId, userId),
      eq(schema.caseBattle.idempotencyKey, idempotencyKey),
    ),
  })
}

export function assertCreateAllowed(
  settings: BattleSettings,
  input: CreateBattleRequest,
) {
  assertBattleMode(input.mode)
  assertBattleVisibility(input.visibility)
  if (!settings.allowedModes.includes(input.mode)) {
    throw badRequest(`Mode ${input.mode} is not available`)
  }
  if (input.visibility === 'public' && !settings.publicEnabled) {
    throw badRequest('Public battle rooms are disabled')
  }
  if (input.slotCount > settings.maxSlots) {
    throw badRequest(`A room may hold at most ${settings.maxSlots} players`)
  }
  if (input.crateSlugs.length > settings.maxRounds) {
    throw badRequest(`A room may contain at most ${settings.maxRounds} rounds`)
  }
  if (input.group) {
    if (!input.teamSize) {
      throw badRequest('A team size is required for grouped rooms')
    }
    if (input.slotCount % input.teamSize !== 0) {
      throw badRequest('The slot count must be divisible by the team size')
    }
    if (input.slotCount < input.teamSize * 2) {
      throw badRequest('A grouped room needs at least two teams')
    }
  } else if (input.teamSize) {
    throw badRequest('A team size is only valid for grouped rooms')
  }
  if (input.fillWithBots && !settings.botEnabled) {
    throw badRequest('Bots are not enabled')
  }
}

export async function resolveCases(
  db: Db,
  crateSlugs: string[],
  requestedCurrency?: string,
) {
  const contexts = await Promise.all(
    crateSlugs.map((slug) => getCrateContext(db, slug, requestedCurrency)),
  )
  const first = contexts[0]
  if (!first) {
    throw badRequest('At least one crate is required')
  }
  const active = first.active
  assertBettingCurrency(active)
  const cases = contexts.map<CaseBattleCaseEntry>((context, index) => {
    if (context.active.code !== active.code) {
      throw badRequest('All crates must use the same currency')
    }
    return {
      baseDecimals: context.baseDecimals,
      basePrice: context.basePrice.toString(),
      coverUrl: context.crate.coverUrl,
      crateId: context.crate.id,
      crateName: context.crate.name,
      crateSlug: context.crate.slug,
      crateVersion: context.crate.version,
      index,
      price: context.price.toString(),
      revisionId: context.revision.id,
    }
  })
  const entryAmount = cases.reduce(
    (sum, entry) => sum + BigInt(entry.price),
    0n,
  )
  return { active, cases, entryAmount }
}

export async function createBattle(
  db: Db,
  config: AppConfig,
  userId: string,
  input: CreateBattleRequest,
  idempotencyKey: string,
) {
  const settings = await loadSettings(db)
  assertCreateAllowed(settings, input)
  const { active, cases, entryAmount } = await resolveCases(
    db,
    input.crateSlugs,
    input.currency,
  )
  const requestHash = battleRequestHash(input, active.code)
  const existing = await findByIdempotency(db, userId, idempotencyKey)
  if (existing) {
    assertIdempotentRequest(existing.requestHash, requestHash)
    return getBattle(db, config, existing.id, userId)
  }

  const limits = getDefaultBetLimits(config, active)
  assertBetAmount(entryAmount, limits)
  const wallet = await ensureWallet(db, userId, active.code)
  const battleId = randomUUID()
  const playerId = randomUUID()
  const risk = riskContext({
    amount: entryAmount,
    battleId,
    currency: active.code,
    playerId,
    userId,
  })

  try {
    await db.transaction(async (tx) => {
      await assertBetAllowedInTransaction(tx, risk)
      const [created] = await tx
        .insert(schema.caseBattle)
        .values({
          cases,
          createdByUserId: userId,
          currency: active.code,
          entryAmount,
          id: battleId,
          idempotencyKey,
          inviteToken:
            input.visibility === 'private' ? battleInviteToken() : null,
          mode: input.mode,
          rakeBps: settings.rakeBps,
          requestHash,
          roundCount: cases.length,
          roundDurationMs: settings.roundDurationMs,
          slotCount: input.slotCount,
          teamSize: input.group ? (input.teamSize ?? null) : null,
          visibility: input.visibility,
        })
        .returning()
      if (!created) {
        throw new Error('Failed to create battle')
      }
      const battle = created
      await insertPlayer(tx, {
        battle,
        clientSeed: input.clientSeed ?? battlePlayerSeed(),
        isBot: false,
        playerId,
        seat: 0,
        userId,
        walletId: wallet.id,
      })
      await debitPlayer(tx, { battle, playerId, walletId: wallet.id })
    })
  } catch (error) {
    if (isRiskRejection(error)) {
      await recordBetRejected(db, risk, error.code)
      throw error
    }
    if (findErrorCode(error) === '23505') {
      const replay = await findByIdempotency(db, userId, idempotencyKey)
      if (replay) {
        assertIdempotentRequest(replay.requestHash, requestHash)
        return getBattle(db, config, replay.id, userId)
      }
    }
    throw error
  }

  if (input.fillWithBots) {
    await fillBattleBots(db, config, userId, battleId)
    await lockAndDraw(db, config, battleId)
  }
  return getBattle(db, config, battleId, userId)
}
