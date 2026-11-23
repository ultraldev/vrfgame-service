import { randomUUID } from 'node:crypto'

import { and, desc, eq, ilike, isNull, lt, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import { conflict, failedDependency, notFound } from '@/lib/domain-errors'
import { findErrorCode } from '@/lib/errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { formatAmount, parseMinorUnits } from '@/lib/money'
import { decryptSeed } from '@/lib/seed-cipher'
import {
  assertIdempotentRequest,
  hashGameBetRequest,
} from '@/modules/game/bets'
import {
  assertBetAmount,
  assertBettingCurrency,
  capPayout,
  getDefaultBetLimits,
} from '@/modules/game/limits'
import {
  assertBetAllowedInTransaction,
  recordBetPayoutInTransaction,
  recordBetRejected,
} from '@/modules/risk/service'
import { isRiskRejection } from '@/modules/risk/util'
import {
  creditInTransaction,
  debitInTransaction,
  finalBalanceAfter,
} from '@/modules/wallet/ledger'
import type { WalletTransaction } from '@/modules/wallet/ledger'
import { ensureWallet } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import {
  consumeCaseNonceInTransaction,
  getOrCreateCaseSeed,
  requireCaseSeed,
  rotateCaseSeed,
} from './fairness'
import type {
  CaseHistoryFilters,
  CaseOpenBatchResponse,
  CaseOpenRequest,
  CaseOpenResponse,
  CrateDetailResponse,
  CrateListFilters,
} from './schema'
import {
  caseUnitInterval,
  convertCratePayout,
  crateMultiplier,
  pickCrateItemIndex,
  totalCrateWeight,
} from './util'

type CrateRow = typeof schema.crate.$inferSelect
type CrateRevisionRow = typeof schema.crateRevision.$inferSelect
type CaseOpenRow = typeof schema.caseOpen.$inferSelect
type CurrencyRow = typeof schema.currency.$inferSelect

export interface CrateContext {
  active: CurrencyRow
  baseDecimals: number
  basePrice: bigint
  crate: CrateRow
  price: bigint
  revision: CrateRevisionRow
}

interface OpenCrateInput extends CaseOpenRequest {
  batchCount?: number
  idempotencyKey: string
}

async function publishedCrate(db: Db, slug: string) {
  const row = await db.query.crate.findFirst({
    where: and(
      eq(schema.crate.slug, slug),
      eq(schema.crate.status, 'published'),
    ),
  })
  if (!row?.currentRevisionId || !row.baseCurrency) {
    throw notFound('Crate not found')
  }
  return row
}

export async function getCrateContext(
  db: Db,
  slug: string,
  requestedCurrency?: string,
): Promise<CrateContext> {
  const crate = await publishedCrate(db, slug)
  const [revision, active, base] = await Promise.all([
    db.query.crateRevision.findFirst({
      where: eq(schema.crateRevision.id, crate.currentRevisionId ?? ''),
    }),
    findCurrency(db, requestedCurrency),
    findCurrency(db, crate.baseCurrency ?? undefined),
  ])
  if (!revision) {
    throw notFound('Crate revision not found')
  }
  const [priceRow, basePriceRow] = await Promise.all([
    db.query.cratePrice.findFirst({
      where: and(
        eq(schema.cratePrice.crateId, crate.id),
        eq(schema.cratePrice.currency, active.code),
      ),
    }),
    db.query.cratePrice.findFirst({
      where: and(
        eq(schema.cratePrice.crateId, crate.id),
        eq(schema.cratePrice.currency, base.code),
      ),
    }),
  ])
  if (!priceRow || !basePriceRow) {
    throw notFound('Crate price is not available for this currency')
  }

  return {
    active,
    baseDecimals: base.decimals,
    basePrice: basePriceRow.price,
    crate,
    price: priceRow.price,
    revision,
  }
}

function parseItemPayout(item: { payout: string }) {
  return parseMinorUnits(item.payout)
}

function maxMultiplier(revision: CrateRevisionRow, basePrice: bigint) {
  let maxCenti = 0n
  for (const item of revision.items) {
    const payout = parseItemPayout(item)
    if (basePrice <= 0n) {
      continue
    }
    const centi = (payout * 100n) / basePrice
    if (centi > maxCenti) {
      maxCenti = centi
    }
  }
  return `${maxCenti / 100n}.${(maxCenti % 100n).toString().padStart(2, '0')}`
}

function crateSummary(context: CrateContext) {
  return {
    coverUrl: context.crate.coverUrl,
    currency: context.active.code,
    decimals: context.active.decimals,
    id: context.crate.id,
    maxMultiplier: maxMultiplier(context.revision, context.basePrice),
    name: context.crate.name,
    price: formatAmount(context.price, context.active.decimals),
    rtpBps: context.revision.rtpBps,
    slug: context.crate.slug,
    sortOrder: context.crate.sortOrder,
    tag: context.crate.tag,
    version: context.crate.version,
  }
}

function crateDetail(context: CrateContext): CrateDetailResponse {
  const total = totalCrateWeight(context.revision.items)
  return {
    ...crateSummary(context),
    items: context.revision.items.map((item) => {
      const probability = total > 0 ? item.weight / total : 0
      return {
        id: item.id,
        imageUrl: item.imageUrl,
        multiplier: crateMultiplier(parseItemPayout(item), context.basePrice),
        name: item.name,
        oddsPercent: (probability * 100).toFixed(4),
        oneIn:
          probability > 0 && probability < 0.0001
            ? Math.round(1 / probability)
            : null,
        rarity: item.rarity,
        slug: item.slug,
        sortOrder: item.sortOrder,
        weight: item.weight,
      }
    }),
  }
}

export async function listCrates(db: Db, query: CrateListFilters) {
  const active = await findCurrency(db, query.currency)
  const filters: SQL[] = [
    eq(schema.crate.status, 'published'),
    eq(schema.cratePrice.currency, active.code),
  ]
  if (query.tag) {
    filters.push(eq(schema.crate.tag, query.tag))
  }
  if (query.search) {
    const pattern = `%${query.search}%`
    const search = or(
      ilike(schema.crate.name, pattern),
      ilike(schema.crate.slug, pattern),
    )
    if (search) {
      filters.push(search)
    }
  }

  const rows = await db
    .select({ crate: schema.crate })
    .from(schema.crate)
    .innerJoin(
      schema.cratePrice,
      eq(schema.cratePrice.crateId, schema.crate.id),
    )
    .where(and(...filters))
    .orderBy(schema.crate.sortOrder, schema.crate.slug)
    .limit(query.limit)

  const items = await Promise.all(
    rows.map(({ crate }) => getCrateContext(db, crate.slug, active.code)),
  )
  return {
    currency: active.code,
    decimals: active.decimals,
    items: items.map(crateSummary),
  }
}

export async function getCrate(
  db: Db,
  slug: string,
  requestedCurrency?: string,
) {
  return crateDetail(await getCrateContext(db, slug, requestedCurrency))
}

export function getActiveCaseSeed(db: Db, config: AppConfig, userId: string) {
  return getOrCreateCaseSeed(db, config, userId)
}

export function rotateActiveCaseSeed(
  db: Db,
  config: AppConfig,
  userId: string,
) {
  return rotateCaseSeed(db, config, userId)
}

async function openResponse(
  db: Db,
  open: CaseOpenRow,
  balanceAfter?: bigint,
): Promise<CaseOpenResponse> {
  if (!open.seedId) {
    throw failedDependency('Case open seed is missing')
  }
  const [revision, seed, active] = await Promise.all([
    db.query.crateRevision.findFirst({
      where: eq(schema.crateRevision.id, open.revisionId),
    }),
    requireCaseSeed(db, open.seedId),
    findCurrency(db, open.currency),
  ])
  const item = revision?.items[open.result.itemIndex]
  if (!revision || !item) {
    throw failedDependency('Case open revision item is missing')
  }

  return {
    amount: formatAmount(open.amount, active.decimals),
    balanceAfter:
      balanceAfter === undefined
        ? null
        : formatAmount(balanceAfter, active.decimals),
    clientSeed: open.clientSeed,
    crateSlug: open.result.crateSlug,
    crateVersion: open.result.crateVersion,
    createdAt: open.createdAt.toISOString(),
    currency: open.currency,
    decimals: active.decimals,
    id: open.id,
    item: {
      id: item.id,
      imageUrl: item.imageUrl,
      multiplier: crateMultiplier(open.payout, open.amount),
      name: item.name,
      rarity: item.rarity,
      slug: item.slug,
    },
    itemIndex: open.result.itemIndex,
    multiplier: crateMultiplier(open.payout, open.amount),
    nonce: open.nonce,
    payout: formatAmount(open.payout, active.decimals),
    payoutCapped: open.result.payoutCapped,
    revisionId: open.revisionId,
    serverSeedHash: seed.serverSeedHash,
    won: open.payout > open.amount,
  }
}

interface CaseOpenRiskContext {
  amount: bigint
  currency: string
  game: string
  idempotencyKey: string
  userId: string
}

interface CrateOpenSettlementInput {
  clientSeed: string
  config: AppConfig
  context: CrateContext
  idempotencyKey: string
  maxPayout: bigint | null
  requestHash: string
  riskContext: CaseOpenRiskContext
  userId: string
  walletId: string
}

interface CrateOpenSettlement {
  balanceAfter: bigint | null
  open: CaseOpenRow
}

async function openCrateInTransaction(
  tx: WalletTransaction,
  input: CrateOpenSettlementInput,
): Promise<CrateOpenSettlement> {
  const existing = await tx.query.caseOpen.findFirst({
    where: and(
      eq(schema.caseOpen.userId, input.userId),
      eq(schema.caseOpen.idempotencyKey, input.idempotencyKey),
    ),
  })
  if (existing) {
    assertIdempotentRequest(existing.requestHash, input.requestHash)
    return { balanceAfter: null, open: existing }
  }

  await assertBetAllowedInTransaction(tx, input.riskContext)
  const seed = await consumeCaseNonceInTransaction(
    tx,
    input.config,
    input.userId,
  )
  const unit = caseUnitInterval(seed.serverSeed, input.clientSeed, seed.nonce)
  const itemIndex = pickCrateItemIndex(input.context.revision.items, unit)
  const item = input.context.revision.items[itemIndex]
  if (!item) {
    throw failedDependency('Case drop table selection failed')
  }
  const theoretical = convertCratePayout(
    parseItemPayout(item),
    input.context.basePrice,
    input.context.price,
  )
  const payout = capPayout(theoretical, input.maxPayout)
  const openId = randomUUID()
  const result = {
    crateId: input.context.crate.id,
    crateSlug: input.context.crate.slug,
    crateVersion: input.context.crate.version,
    itemId: item.id,
    itemIndex,
    itemPayout: item.payout,
    payoutCapped: payout < theoretical,
    revisionId: input.context.revision.id,
  }

  await recordBetPayoutInTransaction(tx, input.riskContext, payout)

  const debit = await debitInTransaction(tx, {
    amount: input.context.price,
    idempotencyKey: `case:${input.idempotencyKey}:debit`,
    reference: {
      referenceId: openId,
      referenceType: WALLET_REFERENCES.caseBet,
    },
    walletId: input.walletId,
  })
  let balanceAfter = debit.balanceAfter
  if (payout > 0n) {
    const credit = await creditInTransaction(tx, {
      amount: payout,
      idempotencyKey: `case:${input.idempotencyKey}:payout`,
      reference: {
        referenceId: openId,
        referenceType: WALLET_REFERENCES.casePayout,
      },
      walletId: input.walletId,
    })
    balanceAfter = credit.balanceAfter
  }

  const [created] = await tx
    .insert(schema.caseOpen)
    .values({
      amount: input.context.price,
      clientSeed: input.clientSeed,
      crateId: input.context.crate.id,
      currency: input.context.active.code,
      id: openId,
      idempotencyKey: input.idempotencyKey,
      nonce: seed.nonce,
      payout,
      requestHash: input.requestHash,
      result,
      revisionId: input.context.revision.id,
      seedId: seed.seedId,
      status: 'settled',
      userId: input.userId,
      walletId: input.walletId,
    })
    .returning()
  if (!created) {
    throw failedDependency('Failed to record case open')
  }
  return { balanceAfter, open: created }
}

async function settlementResponse(
  db: Db,
  settlement: CrateOpenSettlement,
  idempotencyKey: string,
  walletId: string,
) {
  const balanceAfter =
    settlement.balanceAfter ??
    (await finalBalanceAfter(db, walletId, [
      `case:${idempotencyKey}:payout`,
      `case:${idempotencyKey}:debit`,
    ]))
  return openResponse(db, settlement.open, balanceAfter ?? undefined)
}

export async function openCrate(
  db: Db,
  config: AppConfig,
  userId: string,
  input: OpenCrateInput,
): Promise<CaseOpenResponse> {
  const context = await getCrateContext(db, input.crateSlug, input.currency)
  const requestHash = hashGameBetRequest('case', {
    clientSeed: input.clientSeed,
    crateSlug: context.crate.slug,
    crateVersion: context.crate.version,
    currency: context.active.code,
    ...(input.batchCount === undefined ? {} : { count: input.batchCount }),
  })
  const existing = await db.query.caseOpen.findFirst({
    where: and(
      eq(schema.caseOpen.userId, userId),
      eq(schema.caseOpen.idempotencyKey, input.idempotencyKey),
    ),
  })
  if (existing) {
    assertIdempotentRequest(existing.requestHash, requestHash)
    const wallet = await ensureWallet(db, userId, context.active.code)
    return openResponse(
      db,
      existing,
      (await finalBalanceAfter(db, wallet.id, [
        `case:${input.idempotencyKey}:payout`,
        `case:${input.idempotencyKey}:debit`,
      ])) ?? undefined,
    )
  }

  assertBettingCurrency(context.active)
  const limits = getDefaultBetLimits(config, context.active)
  assertBetAmount(context.price, limits)
  const wallet = await ensureWallet(db, userId, context.active.code)
  const riskContext = {
    amount: context.price,
    currency: context.active.code,
    game: 'case',
    idempotencyKey: input.idempotencyKey,
    userId,
  }

  try {
    const settlement = await db.transaction((tx) =>
      openCrateInTransaction(tx, {
        clientSeed: input.clientSeed,
        config,
        context,
        idempotencyKey: input.idempotencyKey,
        maxPayout: limits.maxPayout,
        requestHash,
        riskContext,
        userId,
        walletId: wallet.id,
      }),
    )

    return settlementResponse(db, settlement, input.idempotencyKey, wallet.id)
  } catch (error) {
    if (isRiskRejection(error)) {
      await recordBetRejected(db, riskContext, error.code)
      throw error
    }
    if (findErrorCode(error) !== '23505') {
      throw error
    }
    const replay = await db.query.caseOpen.findFirst({
      where: and(
        eq(schema.caseOpen.userId, userId),
        eq(schema.caseOpen.idempotencyKey, input.idempotencyKey),
      ),
    })
    if (!replay) {
      throw error
    }
    assertIdempotentRequest(replay.requestHash, requestHash)
    return openResponse(
      db,
      replay,
      (await finalBalanceAfter(db, wallet.id, [
        `case:${input.idempotencyKey}:payout`,
        `case:${input.idempotencyKey}:debit`,
      ])) ?? undefined,
    )
  }
}

export async function openCrateBatch(
  db: Db,
  config: AppConfig,
  userId: string,
  input: OpenCrateInput & { count: number },
): Promise<CaseOpenBatchResponse> {
  const context = await getCrateContext(db, input.crateSlug, input.currency)
  const requestHash = hashGameBetRequest('case', {
    clientSeed: input.clientSeed,
    count: input.count,
    crateSlug: context.crate.slug,
    crateVersion: context.crate.version,
    currency: context.active.code,
  })
  const first = await db.query.caseOpen.findFirst({
    where: and(
      eq(schema.caseOpen.userId, userId),
      eq(schema.caseOpen.idempotencyKey, `${input.idempotencyKey}:0`),
    ),
  })
  if (first) {
    assertIdempotentRequest(first.requestHash, requestHash)
  }

  const wallet = await ensureWallet(db, userId, context.active.code)
  assertBettingCurrency(context.active)
  const limits = getDefaultBetLimits(config, context.active)
  assertBetAmount(context.price, limits)
  let rejectedContext: CaseOpenRiskContext | null = null

  try {
    const settlements = await db.transaction(async (tx) => {
      await advisoryLock(tx, LOCK_KEYS.caseBatch(userId, input.idempotencyKey))
      const results: CrateOpenSettlement[] = []
      for (let index = 0; index < input.count; index += 1) {
        const itemKey = `${input.idempotencyKey}:${index}`
        rejectedContext = {
          amount: context.price,
          currency: context.active.code,
          game: 'case',
          idempotencyKey: itemKey,
          userId,
        }
        results.push(
          await openCrateInTransaction(tx, {
            clientSeed: input.clientSeed,
            config,
            context,
            idempotencyKey: itemKey,
            maxPayout: limits.maxPayout,
            requestHash,
            riskContext: rejectedContext,
            userId,
            walletId: wallet.id,
          }),
        )
      }
      return results
    })

    const opens: CaseOpenResponse[] = []
    for (const [index, settlement] of settlements.entries()) {
      opens.push(
        await settlementResponse(
          db,
          settlement,
          `${input.idempotencyKey}:${index}`,
          wallet.id,
        ),
      )
    }
    return { opens }
  } catch (error) {
    if (isRiskRejection(error) && rejectedContext) {
      await recordBetRejected(db, rejectedContext, error.code)
    }
    if (findErrorCode(error) !== '23505') {
      throw error
    }
    const replay = await db.query.caseOpen.findMany({
      where: and(
        eq(schema.caseOpen.userId, userId),
        ...Array.from({ length: input.count }, (_, index) =>
          eq(
            schema.caseOpen.idempotencyKey,
            `${input.idempotencyKey}:${index}`,
          ),
        ),
      ),
    })
    if (replay.length !== input.count) {
      throw error
    }
    for (const open of replay) {
      assertIdempotentRequest(open.requestHash, requestHash)
    }
    const byKey = new Map(replay.map((open) => [open.idempotencyKey, open]))
    return {
      opens: await Promise.all(
        Array.from({ length: input.count }, (_, index) => {
          const key = `${input.idempotencyKey}:${index}`
          const open = byKey.get(key)
          if (!open) {
            throw error
          }
          return settlementResponse(
            db,
            { balanceAfter: null, open },
            key,
            wallet.id,
          )
        }),
      ),
    }
  }
}

export async function listCaseOpens(
  db: Db,
  userId: string,
  query: CaseHistoryFilters,
) {
  const filters: SQL[] = [
    eq(schema.caseOpen.userId, userId),
    eq(schema.caseOpen.status, 'settled'),
    isNull(schema.caseOpen.battleId),
  ]
  if (query.crateSlug) {
    const crate = await db.query.crate.findFirst({
      columns: { id: true },
      where: eq(schema.crate.slug, query.crateSlug),
    })
    if (!crate) {
      return { items: [], nextCursor: null }
    }
    filters.push(eq(schema.caseOpen.crateId, crate.id))
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    const createdAt = new Date(cursor.createdAt)
    const condition = or(
      lt(schema.caseOpen.createdAt, createdAt),
      and(
        eq(schema.caseOpen.createdAt, createdAt),
        lt(schema.caseOpen.id, cursor.id),
      ),
    )
    if (condition) {
      filters.push(condition)
    }
  }

  const rows = await db.query.caseOpen.findMany({
    limit: query.limit + 1,
    orderBy: [desc(schema.caseOpen.createdAt), desc(schema.caseOpen.id)],
    where: and(...filters),
  })
  const { nextCursor, page } = pageFromRows(rows, query.limit)
  return {
    items: await Promise.all(
      page.map((row) => openResponse(db, row, undefined)),
    ),
    nextCursor,
  }
}

export async function verifyCaseOpen(
  db: Db,
  config: AppConfig,
  userId: string,
  openId: string,
) {
  const open = await db.query.caseOpen.findFirst({
    where: and(
      eq(schema.caseOpen.id, openId),
      eq(schema.caseOpen.userId, userId),
    ),
  })
  if (!open) {
    throw notFound('Case open not found')
  }
  if (!open.seedId) {
    throw conflict('Battle opens are verified through the battle')
  }
  const [revision, seed] = await Promise.all([
    db.query.crateRevision.findFirst({
      where: eq(schema.crateRevision.id, open.revisionId),
    }),
    requireCaseSeed(db, open.seedId),
  ])
  if (!revision) {
    throw notFound('Crate revision not found')
  }
  const expectedItemIndex = pickCrateItemIndex(
    revision.items,
    caseUnitInterval(
      decryptSeed(seed.serverSeed, config),
      open.clientSeed,
      open.nonce,
    ),
  )
  const revealed = seed.status === 'revealed'
  return {
    clientSeed: open.clientSeed,
    expectedItemIndex,
    itemIndex: open.result.itemIndex,
    message: revealed
      ? 'Verification data is complete'
      : 'Server seed is not revealed yet',
    nonce: open.nonce,
    openId: open.id,
    revisionId: open.revisionId,
    serverSeed: revealed ? decryptSeed(seed.serverSeed, config) : null,
    serverSeedHash: seed.serverSeedHash,
    valid: expectedItemIndex === open.result.itemIndex,
    weights: revision.items.map((item) => item.weight),
  }
}
