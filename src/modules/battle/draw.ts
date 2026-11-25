import { randomBytes, randomUUID } from 'node:crypto'

import { asc, eq, inArray } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { conflict, failedDependency, notFound } from '@/lib/domain-errors'
import { parseMinorUnits } from '@/lib/money'
import { encryptSeed } from '@/lib/seed-cipher'
import {
  caseUnitInterval,
  convertCratePayout,
  pickCrateItemIndex,
} from '@/modules/case/util'
import { hashGameBetRequest } from '@/modules/game/bets'
import type { WalletTransaction } from '@/modules/wallet/ledger'

import { battleNonce } from './engine'
import { lockBattle } from './funding'
import { hashServerSeed } from './helpers'
import { battleClientSeed } from './util'

type BattleRow = typeof schema.caseBattle.$inferSelect
type BattlePlayerRow = typeof schema.caseBattlePlayer.$inferSelect
type CaseBattleCaseEntry =
  (typeof schema.caseBattle.$inferSelect)['cases'][number]

export async function loadRevisions(
  db: Pick<Db, 'query'>,
  entries: CaseBattleCaseEntry[],
) {
  const revisions = await db.query.crateRevision.findMany({
    where: inArray(
      schema.crateRevision.id,
      entries.map((entry) => entry.revisionId),
    ),
  })
  return new Map(revisions.map((revision) => [revision.id, revision]))
}

async function insertBattleOpen(
  tx: WalletTransaction,
  input: {
    battle: BattleRow
    clientSeed: string
    entry: CaseBattleCaseEntry
    nonce: number
    player: BattlePlayerRow
    result: {
      crateId: string
      crateSlug: string
      crateVersion: number
      itemId: string
      itemIndex: number
      itemPayout: string
      payoutCapped: boolean
      revisionId: string
    }
  },
) {
  if (!input.player.userId) {
    throw new Error('Battle opens can only be created for human players')
  }
  const openId = randomUUID()
  await tx.insert(schema.caseOpen).values({
    amount: BigInt(input.entry.price),
    battleId: input.battle.id,
    clientSeed: input.clientSeed,
    crateId: input.entry.crateId,
    currency: input.battle.currency,
    id: openId,
    idempotencyKey: `battle:${input.battle.id}:seat:${input.player.id}:round:${input.entry.index}`,
    nonce: input.nonce,
    payout: 0n,
    requestHash: hashGameBetRequest('case_battle_round', {
      battleId: input.battle.id,
      roundIndex: input.entry.index,
      seat: input.player.seat,
    }),
    result: input.result,
    revisionId: input.entry.revisionId,
    seedId: null,
    status: 'settled',
    userId: input.player.userId,
    walletId: input.player.walletId,
  })
  return openId
}

/**
 * Draws every crate for a full room and locks it. Extracted so a room that
 * fills through `joinBattle` can be drawn inside the same transaction that
 * seats the last player: if the draw fails there, the seat debit is rolled back
 * instead of leaving the player charged in a room that never starts.
 */
export async function drawBattleInTransaction(
  tx: WalletTransaction,
  config: AppConfig,
  battleId: string,
) {
  {
    const battle = await lockBattle(tx, battleId)
    if (battle.status !== 'waiting') {
      return null
    }
    const players = await tx.query.caseBattlePlayer.findMany({
      orderBy: [asc(schema.caseBattlePlayer.seat)],
      where: eq(schema.caseBattlePlayer.battleId, battleId),
    })
    if (players.length < 2) {
      throw conflict('A room needs two funded seats before it can start')
    }
    if (battle.teamSize && players.length < battle.slotCount) {
      throw conflict('A grouped room must be full before it can start')
    }
    const revisions = await loadRevisions(tx, battle.cases)
    const serverSeed = randomBytes(32).toString('hex')
    const serverSeedHash = hashServerSeed(serverSeed)
    const clientSeed = battleClientSeed(
      players.map((player) => player.clientSeed),
    )
    const now = new Date()
    for (const entry of battle.cases) {
      const revision = revisions.get(entry.revisionId)
      if (!revision) {
        throw notFound(`Crate revision ${entry.revisionId} is not available`)
      }
      const price = BigInt(entry.price)
      const basePrice = BigInt(entry.basePrice)
      for (const player of players) {
        const nonce = battleNonce(entry.index, player.seat, battle.slotCount)
        const itemIndex = pickCrateItemIndex(
          revision.items,
          caseUnitInterval(serverSeed, clientSeed, nonce),
        )
        const item = revision.items[itemIndex]
        if (!item) {
          throw failedDependency('Battle crate selection failed')
        }
        const itemPayout = parseMinorUnits(item.payout)
        const value = convertCratePayout(itemPayout, basePrice, price)
        const result = {
          crateId: entry.crateId,
          crateSlug: entry.crateSlug,
          crateVersion: entry.crateVersion,
          itemId: item.id,
          itemIndex,
          itemPayout: item.payout,
          payoutCapped: false,
          revisionId: entry.revisionId,
        }
        const roundResult = {
          crateId: entry.crateId,
          crateSlug: entry.crateSlug,
          itemId: item.id,
          itemImageUrl: item.imageUrl,
          itemIndex,
          itemName: item.name,
          itemRarity: item.rarity,
          multiplierCenti: Number((value * 100n) / price),
          revisionId: entry.revisionId,
        }
        const openId = player.isBot
          ? null
          : await insertBattleOpen(tx, {
              battle,
              clientSeed,
              entry,
              nonce,
              player,
              result,
            })
        await tx.insert(schema.caseBattleRound).values({
          battleId,
          crateId: entry.crateId,
          id: randomUUID(),
          nonce,
          openId,
          playerId: player.id,
          result: roundResult,
          revisionId: entry.revisionId,
          roundIndex: entry.index,
          seat: player.seat,
          value,
        })
      }
    }
    const [locked] = await tx
      .update(schema.caseBattle)
      .set({
        clientSeed,
        lockedAt: now,
        serverSeed: encryptSeed(serverSeed, config),
        serverSeedHash,
        status: 'locked',
        updatedAt: now,
      })
      .where(eq(schema.caseBattle.id, battleId))
      .returning()
    return locked ?? null
  }
}

export function lockAndDraw(db: Db, config: AppConfig, battleId: string) {
  return db.transaction((tx) => drawBattleInTransaction(tx, config, battleId))
}
