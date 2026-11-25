import { randomUUID } from 'node:crypto'

import { and, asc, eq, ilike, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { domainError } from '@/lib/domain-errors'
import { formatAmount, parseAmount } from '@/lib/money'
import {
  claimUploadInTransaction,
  detachUploadsForResources,
} from '@/modules/uploads/service'
import type { Storage } from '@/plugins/storage'

import { objectRecord, pageOffset } from '../common'
import type {
  AdminCreateGame,
  AdminCreateGameAsset,
  AdminCreateGameProvider,
  AdminGameProvidersQuery,
  AdminGamesQuery,
  AdminUpdateGame,
  AdminUpdateGameAsset,
  AdminUpdateGameProvider,
  AdminUpsertGameLimit,
} from './schema'
import { AssetType } from './schema'

function gameRecord(
  game: typeof schema.game.$inferSelect & {
    assets: (typeof schema.gameAsset.$inferSelect)[]
    riskLimits: (typeof schema.gameRiskLimit.$inferSelect)[]
  },
  decimals: Map<string, number>,
) {
  return {
    assets: game.assets
      .toSorted(
        (left, right) =>
          left.sortOrder - right.sortOrder ||
          left.type.localeCompare(right.type) ||
          left.locale.localeCompare(right.locale),
      )
      .map((asset) => ({
        createdAt: asset.createdAt.toISOString(),
        gameId: asset.gameId,
        id: asset.id,
        locale: asset.locale,
        sortOrder: asset.sortOrder,
        type: AssetType.parse(asset.type),
        url: asset.url,
      })),
    category: game.category,
    config: game.config === null ? null : objectRecord(game.config),
    createdAt: game.createdAt.toISOString(),
    id: game.id,
    isFeatured: game.isFeatured,
    isHot: game.isHot,
    isNew: game.isNew,
    launchType: game.launchType,
    name: game.name,
    providerGameId: game.providerGameId,
    providerId: game.providerId,
    riskLimits: game.riskLimits
      .toSorted((left, right) => left.currency.localeCompare(right.currency))
      .map((limit) => {
        const scale = decimals.get(limit.currency) ?? 0
        return {
          currency: limit.currency,
          decimals: scale,
          enabled: limit.enabled,
          gameId: limit.gameId,
          maxBet: formatAmount(limit.maxBet, scale),
          maxPayout:
            limit.maxPayout === null
              ? null
              : formatAmount(limit.maxPayout, scale),
          minBet: formatAmount(limit.minBet, scale),
          updatedAt: limit.updatedAt.toISOString(),
        }
      }),
    rtpBps: game.rtp,
    slug: game.slug,
    sortOrder: game.sortOrder,
    status: game.status,
    subcategory: game.subcategory,
    tags: game.tags ?? [],
    updatedAt: game.updatedAt.toISOString(),
    volatility: game.volatility,
  }
}

async function currencyDecimals(db: Db) {
  const currencies = await db.query.currency.findMany({
    columns: { code: true, decimals: true },
  })
  return new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )
}

async function requireGame(db: Db, gameId: string) {
  const game = await db.query.game.findFirst({
    where: eq(schema.game.id, gameId),
    with: { assets: true, riskLimits: true },
  })
  if (!game) {
    throw domainError(404, 'Game not found')
  }
  return game
}

export async function getGame(db: Db, gameId: string) {
  return gameRecord(await requireGame(db, gameId), await currencyDecimals(db))
}

export async function listGames(
  db: Db,
  query: z.infer<typeof AdminGamesQuery>,
) {
  const filters: SQL[] = []
  if (query.category) {
    filters.push(eq(schema.game.category, query.category))
  }
  if (query.isFeatured !== undefined) {
    filters.push(eq(schema.game.isFeatured, query.isFeatured))
  }
  if (query.isHot !== undefined) {
    filters.push(eq(schema.game.isHot, query.isHot))
  }
  if (query.isNew !== undefined) {
    filters.push(eq(schema.game.isNew, query.isNew))
  }
  if (query.providerId) {
    filters.push(eq(schema.game.providerId, query.providerId))
  }
  if (query.search) {
    const pattern = `%${query.search}%`
    const search = or(
      ilike(schema.game.name, pattern),
      ilike(schema.game.slug, pattern),
    )
    if (search) {
      filters.push(search)
    }
  }
  if (query.status) {
    filters.push(eq(schema.game.status, query.status))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted], decimals] = await Promise.all([
    db.query.game.findMany({
      limit: query.pageSize,
      offset: pageOffset(query.page, query.pageSize),
      orderBy: [asc(schema.game.sortOrder), asc(schema.game.slug)],
      where,
      with: { assets: true, riskLimits: true },
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.game)
      .where(where),
    currencyDecimals(db),
  ])
  return {
    items: rows.map((row) => gameRecord(row, decimals)),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function createGame(
  db: Db,
  input: z.infer<typeof AdminCreateGame>,
) {
  if (input.providerId) {
    const provider = await db.query.gameProvider.findFirst({
      columns: { id: true },
      where: eq(schema.gameProvider.id, input.providerId),
    })
    if (!provider) {
      throw domainError(404, 'Game provider not found')
    }
  }
  const [created] = await db
    .insert(schema.game)
    .values({
      category: input.category,
      config: input.config ?? null,
      id: randomUUID(),
      isFeatured: input.isFeatured,
      isHot: input.isHot,
      isNew: input.isNew,
      launchType: input.launchType,
      name: input.name,
      providerGameId: input.providerGameId ?? null,
      providerId: input.providerId ?? null,
      rtp: input.rtpBps ?? null,
      slug: input.slug,
      sortOrder: input.sortOrder,
      status: input.status,
      subcategory: input.subcategory ?? null,
      tags: input.tags ?? null,
      volatility: input.volatility ?? null,
    })
    .returning({ id: schema.game.id })
  if (!created) {
    throw new Error('Failed to create game')
  }
  return getGame(db, created.id)
}

export async function updateGame(
  db: Db,
  gameId: string,
  input: z.infer<typeof AdminUpdateGame>,
) {
  await requireGame(db, gameId)
  if (input.providerId) {
    const provider = await db.query.gameProvider.findFirst({
      columns: { id: true },
      where: eq(schema.gameProvider.id, input.providerId),
    })
    if (!provider) {
      throw domainError(404, 'Game provider not found')
    }
  }
  await db
    .update(schema.game)
    .set({
      ...(input.category === undefined ? {} : { category: input.category }),
      ...(input.config === undefined ? {} : { config: input.config }),
      ...(input.isFeatured === undefined
        ? {}
        : { isFeatured: input.isFeatured }),
      ...(input.isHot === undefined ? {} : { isHot: input.isHot }),
      ...(input.isNew === undefined ? {} : { isNew: input.isNew }),
      ...(input.launchType === undefined
        ? {}
        : { launchType: input.launchType }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.providerGameId === undefined
        ? {}
        : { providerGameId: input.providerGameId }),
      ...(input.providerId === undefined
        ? {}
        : { providerId: input.providerId }),
      ...(input.rtpBps === undefined ? {} : { rtp: input.rtpBps }),
      ...(input.slug === undefined ? {} : { slug: input.slug }),
      ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }),
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.subcategory === undefined
        ? {}
        : { subcategory: input.subcategory }),
      ...(input.tags === undefined ? {} : { tags: input.tags }),
      ...(input.volatility === undefined
        ? {}
        : { volatility: input.volatility }),
      updatedAt: new Date(),
    })
    .where(eq(schema.game.id, gameId))
  return getGame(db, gameId)
}

export async function deleteGame(db: Db, gameId: string) {
  await requireGame(db, gameId)
  const assets = await db
    .select({ id: schema.gameAsset.id })
    .from(schema.gameAsset)
    .where(eq(schema.gameAsset.gameId, gameId))
  const [bet] = await db
    .select({ id: schema.gameBet.id })
    .from(schema.gameBet)
    .where(eq(schema.gameBet.gameId, gameId))
    .limit(1)
  if (bet) {
    throw domainError(409, 'Cannot delete a game with betting history')
  }
  await db.transaction(async (tx) => {
    await detachUploadsForResources(
      tx,
      'game_asset',
      assets.map((asset) => asset.id),
    )
    await tx
      .delete(schema.userFavoriteGame)
      .where(eq(schema.userFavoriteGame.gameId, gameId))
    await tx
      .delete(schema.userRecentGame)
      .where(eq(schema.userRecentGame.gameId, gameId))
    await tx
      .delete(schema.gameRiskLimit)
      .where(eq(schema.gameRiskLimit.gameId, gameId))
    await tx.delete(schema.gameAsset).where(eq(schema.gameAsset.gameId, gameId))
    await tx.delete(schema.game).where(eq(schema.game.id, gameId))
  })
}

export async function listProviders(
  db: Db,
  query: z.infer<typeof AdminGameProvidersQuery>,
) {
  const filters: SQL[] = []
  if (query.search) {
    const pattern = `%${query.search}%`
    const search = or(
      ilike(schema.gameProvider.name, pattern),
      ilike(schema.gameProvider.code, pattern),
    )
    if (search) {
      filters.push(search)
    }
  }
  if (query.status) {
    filters.push(eq(schema.gameProvider.status, query.status))
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db.query.gameProvider.findMany({
      limit: query.pageSize,
      offset: pageOffset(query.page, query.pageSize),
      orderBy: [asc(schema.gameProvider.code)],
      where,
      with: { games: { columns: { id: true } } },
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.gameProvider)
      .where(where),
  ])
  return {
    items: rows.map((row) => ({
      code: row.code,
      config: row.config === null ? null : objectRecord(row.config),
      createdAt: row.createdAt.toISOString(),
      gameCount: row.games.length,
      id: row.id,
      name: row.name,
      status: row.status,
      updatedAt: row.updatedAt.toISOString(),
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

export async function createProvider(
  db: Db,
  input: z.infer<typeof AdminCreateGameProvider>,
) {
  const [created] = await db
    .insert(schema.gameProvider)
    .values({
      code: input.code,
      config: input.config ?? null,
      id: randomUUID(),
      name: input.name,
      status: input.status,
    })
    .returning()
  if (!created) {
    throw new Error('Failed to create game provider')
  }
  return {
    code: created.code,
    config: created.config === null ? null : objectRecord(created.config),
    createdAt: created.createdAt.toISOString(),
    gameCount: 0,
    id: created.id,
    name: created.name,
    status: created.status,
    updatedAt: created.updatedAt.toISOString(),
  }
}

export async function updateProvider(
  db: Db,
  providerId: string,
  input: z.infer<typeof AdminUpdateGameProvider>,
) {
  const [updated] = await db
    .update(schema.gameProvider)
    .set({
      ...(input.config === undefined ? {} : { config: input.config }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.status === undefined ? {} : { status: input.status }),
      updatedAt: new Date(),
    })
    .where(eq(schema.gameProvider.id, providerId))
    .returning()
  if (!updated) {
    throw domainError(404, 'Game provider not found')
  }
  const [counted] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(schema.game)
    .where(eq(schema.game.providerId, providerId))
  return {
    code: updated.code,
    config: updated.config === null ? null : objectRecord(updated.config),
    createdAt: updated.createdAt.toISOString(),
    gameCount: counted?.total ?? 0,
    id: updated.id,
    name: updated.name,
    status: updated.status,
    updatedAt: updated.updatedAt.toISOString(),
  }
}

export async function deleteProvider(db: Db, providerId: string) {
  const [game] = await db
    .select({ id: schema.game.id })
    .from(schema.game)
    .where(eq(schema.game.providerId, providerId))
    .limit(1)
  if (game) {
    throw domainError(409, 'Cannot delete a provider with games')
  }
  const [deleted] = await db
    .delete(schema.gameProvider)
    .where(eq(schema.gameProvider.id, providerId))
    .returning({ id: schema.gameProvider.id })
  if (!deleted) {
    throw domainError(404, 'Game provider not found')
  }
  return deleted
}

export async function createAsset(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  gameId: string,
  input: z.infer<typeof AdminCreateGameAsset>,
) {
  await requireGame(db, gameId)
  const id = randomUUID()
  const created = await db.transaction(async (tx) => {
    const upload = await claimUploadInTransaction(tx, storage, {
      purpose: 'admin',
      resourceId: id,
      resourceType: 'game_asset',
      uploadId: input.uploadId,
    })
    const [asset] = await tx
      .insert(schema.gameAsset)
      .values({
        gameId,
        id,
        locale: input.locale,
        sortOrder: input.sortOrder,
        type: input.type,
        url: upload.url,
      })
      .returning()
    return asset
  })
  if (!created) {
    throw new Error('Failed to create game asset')
  }
  return {
    createdAt: created.createdAt.toISOString(),
    gameId: created.gameId,
    id: created.id,
    locale: created.locale,
    sortOrder: created.sortOrder,
    type: AssetType.parse(created.type),
    url: created.url,
  }
}

export async function updateAsset(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  gameId: string,
  assetId: string,
  input: z.infer<typeof AdminUpdateGameAsset>,
) {
  const updated = await db.transaction(async (tx) => {
    if (input.uploadId !== undefined) {
      await detachUploadsForResources(tx, 'game_asset', [assetId])
    }
    const upload =
      input.uploadId === undefined
        ? undefined
        : await claimUploadInTransaction(tx, storage, {
            purpose: 'admin',
            resourceId: assetId,
            resourceType: 'game_asset',
            uploadId: input.uploadId,
          })
    const [asset] = await tx
      .update(schema.gameAsset)
      .set({
        ...(input.locale === undefined ? {} : { locale: input.locale }),
        ...(input.sortOrder === undefined
          ? {}
          : { sortOrder: input.sortOrder }),
        ...(input.type === undefined ? {} : { type: input.type }),
        ...(upload === undefined ? {} : { url: upload.url }),
      })
      .where(
        and(
          eq(schema.gameAsset.id, assetId),
          eq(schema.gameAsset.gameId, gameId),
        ),
      )
      .returning()
    return asset
  })
  if (!updated) {
    throw domainError(404, 'Game asset not found')
  }
  return {
    createdAt: updated.createdAt.toISOString(),
    gameId: updated.gameId,
    id: updated.id,
    locale: updated.locale,
    sortOrder: updated.sortOrder,
    type: AssetType.parse(updated.type),
    url: updated.url,
  }
}

export async function deleteAsset(db: Db, gameId: string, assetId: string) {
  const [deleted] = await db.transaction(async (tx) => {
    const [asset] = await tx
      .delete(schema.gameAsset)
      .where(
        and(
          eq(schema.gameAsset.id, assetId),
          eq(schema.gameAsset.gameId, gameId),
        ),
      )
      .returning({ id: schema.gameAsset.id })
    if (asset) {
      await detachUploadsForResources(tx, 'game_asset', [asset.id])
    }
    return [asset]
  })
  if (!deleted) {
    throw domainError(404, 'Game asset not found')
  }
  return deleted
}

export async function upsertLimit(
  db: Db,
  gameId: string,
  currencyCode: string,
  input: z.infer<typeof AdminUpsertGameLimit>,
) {
  await requireGame(db, gameId)
  const active = await findCurrency(db, currencyCode)
  const minBet = parseAmount(input.minBet, active.decimals)
  const maxBet = parseAmount(input.maxBet, active.decimals)
  let maxPayout: bigint | null | undefined
  if (input.maxPayout === null) {
    maxPayout = null
  } else if (input.maxPayout !== undefined) {
    maxPayout = parseAmount(input.maxPayout, active.decimals)
  }
  if (minBet <= 0n || maxBet < minBet) {
    throw domainError(400, 'Invalid game bet limits')
  }
  if (maxPayout !== undefined && maxPayout !== null && maxPayout <= 0n) {
    throw domainError(400, 'maxPayout must be positive')
  }
  const existing = await db.query.gameRiskLimit.findFirst({
    where: and(
      eq(schema.gameRiskLimit.gameId, gameId),
      eq(schema.gameRiskLimit.currency, active.code),
    ),
  })
  const [row] = await db
    .insert(schema.gameRiskLimit)
    .values({
      currency: active.code,
      enabled: input.enabled,
      gameId,
      maxBet,
      maxPayout: maxPayout ?? null,
      minBet,
    })
    .onConflictDoUpdate({
      set: {
        enabled: input.enabled,
        maxBet,
        maxPayout:
          maxPayout === undefined ? (existing?.maxPayout ?? null) : maxPayout,
        minBet,
        updatedAt: new Date(),
      },
      target: [schema.gameRiskLimit.gameId, schema.gameRiskLimit.currency],
    })
    .returning()
  if (!row) {
    throw new Error('Failed to upsert game risk limit')
  }
  return {
    currency: row.currency,
    decimals: active.decimals,
    enabled: row.enabled,
    gameId: row.gameId,
    maxBet: formatAmount(row.maxBet, active.decimals),
    maxPayout:
      row.maxPayout === null
        ? null
        : formatAmount(row.maxPayout, active.decimals),
    minBet: formatAmount(row.minBet, active.decimals),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function deleteLimit(
  db: Db,
  gameId: string,
  currencyCode: string,
) {
  const [deleted] = await db
    .delete(schema.gameRiskLimit)
    .where(
      and(
        eq(schema.gameRiskLimit.gameId, gameId),
        eq(schema.gameRiskLimit.currency, currencyCode.toUpperCase()),
      ),
    )
    .returning({ gameId: schema.gameRiskLimit.gameId })
  if (!deleted) {
    throw domainError(404, 'Game risk limit not found')
  }
  return deleted
}
