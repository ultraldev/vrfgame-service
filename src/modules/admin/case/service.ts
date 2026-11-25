import { randomUUID } from 'node:crypto'

import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type * as z from 'zod'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { domainError } from '@/lib/domain-errors'
import { formatAmount, parseAmount, parseMinorUnits } from '@/lib/money'
import { claimUploadInTransaction } from '@/modules/uploads/service'
import type { Storage } from '@/plugins/storage'

import { pageOffset } from '../common'
import type {
  AdminCasesQuery,
  AdminCrateItem,
  AdminCrateItemInput,
  AdminCratePriceInput,
  AdminCrateRevision,
  AdminCreateCase,
  AdminCreateCaseRevision,
  AdminUpdateCase,
} from './schema'
import { CrateStatus, CrateTag, DEFAULT_RTP_CEILING_BPS } from './schema'

interface FrozenItem {
  id: string
  imageUrl: string | null
  name: string
  payout: string
  rarity: string
  slug: string
  sortOrder: number
  weight: number
}

function itemRecord(
  item: FrozenItem,
  baseDecimals: number,
): z.infer<typeof AdminCrateItem> {
  if (
    item.rarity !== 'common' &&
    item.rarity !== 'uncommon' &&
    item.rarity !== 'rare' &&
    item.rarity !== 'legendary'
  ) {
    throw new Error(`Unsupported crate rarity: ${item.rarity}`)
  }
  return {
    id: item.id,
    imageUrl: item.imageUrl,
    name: item.name,
    payout: formatAmount(parseMinorUnits(item.payout), baseDecimals),
    rarity: item.rarity,
    slug: item.slug,
    sortOrder: item.sortOrder,
    weight: item.weight,
  }
}

function revisionRecord(
  row: typeof schema.crateRevision.$inferSelect,
  baseDecimals: number,
): z.infer<typeof AdminCrateRevision> {
  return {
    createdAt: row.createdAt.toISOString(),
    id: row.id,
    items: row.items.map((item) => itemRecord(item, baseDecimals)),
    rtpBps: row.rtpBps,
    version: row.version,
  }
}

export async function caseDetail(db: Db, crateId: string) {
  const row = await db.query.crate.findFirst({
    where: eq(schema.crate.id, crateId),
    with: { prices: true },
  })
  if (!row) {
    throw domainError(404, 'Case not found')
  }
  const revision = row.currentRevisionId
    ? await db.query.crateRevision.findFirst({
        where: eq(schema.crateRevision.id, row.currentRevisionId),
      })
    : null
  const decimals = new Map<string, number>()
  if (row.prices.length > 0) {
    const currencies = await db.query.currency.findMany({
      columns: { code: true, decimals: true },
      where: (table, { inArray }) =>
        inArray(
          table.code,
          row.prices.map((price) => price.currency),
        ),
    })
    for (const currency of currencies) {
      decimals.set(currency.code, currency.decimals)
    }
  }
  return {
    baseCurrency: row.baseCurrency,
    coverUrl: row.coverUrl,
    createdAt: row.createdAt.toISOString(),
    currentRevision: revision
      ? revisionRecord(revision, decimals.get(row.baseCurrency ?? '') ?? 0)
      : null,
    id: row.id,
    name: row.name,
    prices: row.prices
      .toSorted((left, right) => left.currency.localeCompare(right.currency))
      .map((price) => {
        const scale = decimals.get(price.currency) ?? 0
        return {
          currency: price.currency,
          decimals: scale,
          price: formatAmount(price.price, scale),
        }
      }),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    rtpCeilingBps: row.rtpBps,
    slug: row.slug,
    sortOrder: row.sortOrder,
    status: CrateStatus.parse(row.status),
    tag: row.tag === null ? null : CrateTag.parse(row.tag),
    updatedAt: row.updatedAt.toISOString(),
    version: row.version,
  }
}

export async function listCases(
  db: Db,
  query: z.infer<typeof AdminCasesQuery>,
) {
  const filters: SQL[] = []
  if (query.status) {
    filters.push(eq(schema.crate.status, query.status))
  }
  if (query.tag) {
    filters.push(eq(schema.crate.tag, query.tag))
  }
  if (query.search) {
    const pattern = `%${query.search}%`
    const search = sql`(${schema.crate.name} ilike ${pattern} or ${schema.crate.slug} ilike ${pattern})`
    filters.push(search)
  }
  const where = filters.length > 0 ? and(...filters) : undefined
  const [rows, [counted]] = await Promise.all([
    db.query.crate.findMany({
      limit: query.pageSize,
      offset: pageOffset(query.page, query.pageSize),
      orderBy: [asc(schema.crate.sortOrder), asc(schema.crate.slug)],
      where,
    }),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(schema.crate)
      .where(where),
  ])
  return {
    items: await Promise.all(rows.map((row) => caseDetail(db, row.id))),
    page: query.page,
    pageSize: query.pageSize,
    total: counted?.total ?? 0,
  }
}

async function priceMap(
  db: Db,
  prices: z.infer<typeof AdminCratePriceInput>[],
) {
  const result = new Map<string, bigint>()
  for (const price of prices) {
    const code = price.currency.toUpperCase()
    if (result.has(code)) {
      throw domainError(400, `Duplicate price currency: ${code}`)
    }
    const active = await findCurrency(db, code)
    result.set(code, parseAmount(price.price, active.decimals))
  }
  return result
}

async function frozenItems(
  db: Db,
  items: z.infer<typeof AdminCrateItemInput>[],
  baseCurrency: string,
  resolveImage?: (uploadId: string, itemId: string) => Promise<string>,
  existingImages?: ReadonlyMap<string, string | null>,
) {
  const base = await findCurrency(db, baseCurrency)
  const ids = new Set<string>()
  const slugs = new Set<string>()
  const result: FrozenItem[] = []
  for (const item of items.toSorted(
    (left, right) => left.sortOrder - right.sortOrder,
  )) {
    const id = item.id ?? randomUUID()
    if (ids.has(id)) {
      throw domainError(400, `Duplicate item id: ${id}`)
    }
    if (slugs.has(item.slug)) {
      throw domainError(400, `Duplicate item slug: ${item.slug}`)
    }
    ids.add(id)
    slugs.add(item.slug)

    let imageUrl: string | null
    if (item.imageUploadId === null) {
      imageUrl = null
    } else if (item.imageUploadId === undefined) {
      imageUrl = existingImages?.get(id) ?? null
    } else {
      if (!resolveImage) {
        throw new Error('Upload resolver is required for item images')
      }
      imageUrl = await resolveImage(item.imageUploadId, id)
    }

    result.push({
      id,
      imageUrl,
      name: item.name,
      payout: parseAmount(item.payout, base.decimals).toString(),
      rarity: item.rarity,
      slug: item.slug,
      sortOrder: item.sortOrder,
      weight: item.weight,
    })
  }
  return result
}

function computedRtpBps(items: FrozenItem[], basePrice: bigint) {
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0)
  if (totalWeight === 0 || basePrice <= 0n) {
    throw domainError(400, 'Invalid case price or item weights')
  }
  const payout = items.reduce(
    (sum, item) => sum + BigInt(item.payout) * BigInt(item.weight),
    0n,
  )
  return Number((payout * 10_000n) / (basePrice * BigInt(totalWeight)))
}

async function insertRevision(
  db: Db,
  crateId: string,
  version: number,
  rtpBps: number,
  items: FrozenItem[],
) {
  const [revision] = await db
    .insert(schema.crateRevision)
    .values({
      crateId,
      id: randomUUID(),
      items,
      rtpBps,
      version,
    })
    .returning()
  if (!revision) {
    throw new Error('Failed to create case revision')
  }
  return revision
}

export async function createCase(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  input: z.infer<typeof AdminCreateCase>,
) {
  const baseCurrency = await findCurrency(db, input.baseCurrency)
  const prices = await priceMap(db, input.prices)
  if (!prices.has(baseCurrency.code)) {
    throw domainError(400, 'Base currency must be present in case prices')
  }
  const basePrice = prices.get(baseCurrency.code)
  if (basePrice === undefined) {
    throw new Error('Base price missing')
  }
  const rtpCeilingBps = input.rtpCeilingBps ?? DEFAULT_RTP_CEILING_BPS
  const crateId = randomUUID()
  await db.transaction(async (tx) => {
    const cover =
      input.coverUploadId === undefined || input.coverUploadId === null
        ? undefined
        : await claimUploadInTransaction(tx, storage, {
            purpose: 'admin',
            resourceId: crateId,
            resourceType: 'case_cover',
            uploadId: input.coverUploadId,
          })
    const items = await frozenItems(
      tx,
      input.items,
      baseCurrency.code,
      async (uploadId, itemId) => {
        const upload = await claimUploadInTransaction(tx, storage, {
          purpose: 'admin',
          resourceId: itemId,
          resourceType: 'case_item',
          uploadId,
        })
        return upload.url
      },
    )
    const rtpBps = computedRtpBps(items, basePrice)
    if (rtpBps > rtpCeilingBps) {
      throw domainError(400, 'Case RTP exceeds its configured ceiling')
    }
    await tx.insert(schema.crate).values({
      baseCurrency: baseCurrency.code,
      coverUrl: cover?.url ?? null,
      id: crateId,
      name: input.name,
      rtpBps: rtpCeilingBps,
      slug: input.slug,
      sortOrder: input.sortOrder,
      status: 'draft',
      tag: input.tag ?? null,
      version: 1,
    })
    const revision = await insertRevision(tx, crateId, 1, rtpBps, items)
    await tx
      .update(schema.crate)
      .set({ currentRevisionId: revision.id })
      .where(eq(schema.crate.id, crateId))
    await tx.insert(schema.cratePrice).values(
      [...prices.entries()].map(([currency, price]) => ({
        crateId,
        currency,
        price,
      })),
    )
  })
  return caseDetail(db, crateId)
}

async function requireCase(db: Db, caseId: string) {
  const row = await db.query.crate.findFirst({
    where: eq(schema.crate.id, caseId),
  })
  if (!row) {
    throw domainError(404, 'Case not found')
  }
  return row
}

function assertCaseTransition(
  current: string,
  next: z.infer<typeof CrateStatus>,
  hasRevision: boolean,
) {
  const allowed =
    (current === 'draft' && (next === 'published' || next === 'archived')) ||
    (current === 'published' && next === 'archived') ||
    current === next
  if (!allowed) {
    throw domainError(409, `Cannot transition case from ${current} to ${next}`)
  }
  if (next === 'published' && !hasRevision) {
    throw domainError(409, 'Case has no revision to publish')
  }
}

export async function updateCase(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  caseId: string,
  input: z.infer<typeof AdminUpdateCase>,
) {
  const row = await requireCase(db, caseId)
  if (row.status === 'archived' && input.status === undefined) {
    throw domainError(409, 'Archived cases cannot be edited')
  }
  if (input.status) {
    assertCaseTransition(
      row.status,
      input.status,
      row.currentRevisionId !== null,
    )
  }
  const [updated] = await db.transaction(async (tx) => {
    let coverUrl: string | null | undefined
    if (input.coverUploadId === undefined) {
      coverUrl = undefined
    } else if (input.coverUploadId === null) {
      coverUrl = null
    } else {
      const cover = await claimUploadInTransaction(tx, storage, {
        purpose: 'admin',
        resourceId: caseId,
        resourceType: 'case_cover',
        uploadId: input.coverUploadId,
      })
      coverUrl = cover.url
    }
    return tx
      .update(schema.crate)
      .set({
        ...(coverUrl === undefined ? {} : { coverUrl }),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.rtpCeilingBps === undefined
          ? {}
          : { rtpBps: input.rtpCeilingBps }),
        ...(input.sortOrder === undefined
          ? {}
          : { sortOrder: input.sortOrder }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.tag === undefined ? {} : { tag: input.tag }),
        ...(input.status === 'published' && row.status !== 'published'
          ? { publishedAt: row.publishedAt ?? new Date() }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.crate.id, caseId))
      .returning({ id: schema.crate.id })
  })
  if (!updated) {
    throw domainError(404, 'Case not found')
  }
  return caseDetail(db, caseId)
}

export async function createRevision(
  db: Db,
  storage: Pick<Storage, 'publicUrl'>,
  caseId: string,
  input: z.infer<typeof AdminCreateCaseRevision>,
) {
  const row = await requireCase(db, caseId)
  if (row.status !== 'draft') {
    throw domainError(409, 'Only draft cases can receive a new active revision')
  }
  if (!row.baseCurrency) {
    throw domainError(409, 'Case base currency is not configured')
  }
  const baseCurrency = row.baseCurrency
  const price = await db.query.cratePrice.findFirst({
    where: and(
      eq(schema.cratePrice.crateId, caseId),
      eq(schema.cratePrice.currency, row.baseCurrency),
    ),
  })
  if (!price) {
    throw domainError(409, 'Case base price is not configured')
  }
  const currentRevision = row.currentRevisionId
    ? await db.query.crateRevision.findFirst({
        where: eq(schema.crateRevision.id, row.currentRevisionId),
      })
    : undefined
  const existingImages = new Map(
    currentRevision?.items.map((item) => [item.id, item.imageUrl]),
  )
  const [latest] = await db
    .select({
      version: sql<number>`coalesce(max(${schema.crateRevision.version}), 0)::int`,
    })
    .from(schema.crateRevision)
    .where(eq(schema.crateRevision.crateId, caseId))
  const version = (latest?.version ?? 0) + 1
  await db.transaction(async (tx) => {
    const items = await frozenItems(
      tx,
      input.items,
      baseCurrency,
      async (uploadId, itemId) => {
        const upload = await claimUploadInTransaction(tx, storage, {
          purpose: 'admin',
          resourceId: itemId,
          resourceType: 'case_item',
          uploadId,
        })
        return upload.url
      },
      existingImages,
    )
    const computed = computedRtpBps(items, price.price)
    const ceiling = Math.min(input.rtpBps, row.rtpBps ?? input.rtpBps)
    if (computed > ceiling) {
      throw domainError(400, 'Case RTP exceeds the configured limit')
    }
    const revision = await insertRevision(tx, caseId, version, computed, items)
    await tx
      .update(schema.crate)
      .set({
        currentRevisionId: revision.id,
        rtpBps: input.rtpBps,
        updatedAt: new Date(),
        version,
      })
      .where(eq(schema.crate.id, caseId))
  })
  return caseDetail(db, caseId)
}

export async function upsertPrice(
  db: Db,
  caseId: string,
  currencyCode: string,
  priceInput: string,
) {
  const row = await requireCase(db, caseId)
  if (row.status !== 'draft') {
    throw domainError(409, 'Only draft case prices can be edited')
  }
  const active = await findCurrency(db, currencyCode)
  const price = parseAmount(priceInput, active.decimals)
  const [saved] = await db
    .insert(schema.cratePrice)
    .values({ crateId: caseId, currency: active.code, price })
    .onConflictDoUpdate({
      set: { price },
      target: [schema.cratePrice.crateId, schema.cratePrice.currency],
    })
    .returning()
  if (!saved) {
    throw new Error('Failed to save case price')
  }
  return {
    currency: active.code,
    decimals: active.decimals,
    price: formatAmount(saved.price, active.decimals),
  }
}

export async function deletePrice(
  db: Db,
  caseId: string,
  currencyCode: string,
) {
  const row = await requireCase(db, caseId)
  if (row.status !== 'draft') {
    throw domainError(409, 'Only draft case prices can be edited')
  }
  const code = currencyCode.toUpperCase()
  if (row.baseCurrency === code) {
    throw domainError(409, 'Base currency price cannot be removed')
  }
  const [deleted] = await db
    .delete(schema.cratePrice)
    .where(
      and(
        eq(schema.cratePrice.crateId, caseId),
        eq(schema.cratePrice.currency, code),
      ),
    )
    .returning({ currency: schema.cratePrice.currency })
  if (!deleted) {
    throw domainError(404, 'Case price not found')
  }
  return deleted
}

export async function deleteCase(db: Db, caseId: string) {
  await requireCase(db, caseId)
  const [open] = await db
    .select({ id: schema.caseOpen.id })
    .from(schema.caseOpen)
    .where(eq(schema.caseOpen.crateId, caseId))
    .limit(1)
  const [battleRound] = await db
    .select({ id: schema.caseBattleRound.id })
    .from(schema.caseBattleRound)
    .where(eq(schema.caseBattleRound.crateId, caseId))
    .limit(1)
  const [battle] = await db
    .select({ id: schema.caseBattle.id })
    .from(schema.caseBattle)
    .where(
      sql`${schema.caseBattle.cases} @> ${JSON.stringify([{ crateId: caseId }])}::jsonb`,
    )
    .limit(1)
  if (open || battleRound || battle) {
    throw domainError(409, 'Cannot delete a case with opening history')
  }
  await db.transaction(async (tx) => {
    await tx
      .delete(schema.cratePrice)
      .where(eq(schema.cratePrice.crateId, caseId))
    await tx
      .delete(schema.crateRevision)
      .where(eq(schema.crateRevision.crateId, caseId))
    await tx.delete(schema.crate).where(eq(schema.crate.id, caseId))
  })
}

export async function cloneCase(db: Db, caseId: string) {
  const row = await requireCase(db, caseId)
  if (!row.currentRevisionId) {
    throw domainError(409, 'Case has no revision to clone')
  }
  const [prices, revision] = await Promise.all([
    db.query.cratePrice.findMany({
      where: eq(schema.cratePrice.crateId, caseId),
    }),
    db.query.crateRevision.findFirst({
      where: eq(schema.crateRevision.id, row.currentRevisionId),
    }),
  ])
  if (!revision) {
    throw domainError(409, 'Case revision not found')
  }
  const cloneId = randomUUID()
  const cloneRevisionId = randomUUID()
  const suffix = cloneId.slice(0, 6)
  await db.transaction(async (tx) => {
    await tx.insert(schema.crate).values({
      baseCurrency: row.baseCurrency,
      coverUrl: row.coverUrl,
      currentRevisionId: cloneRevisionId,
      id: cloneId,
      name: `${row.name} copy`,
      rtpBps: row.rtpBps,
      slug: `${row.slug}-copy-${suffix}`,
      sortOrder: row.sortOrder,
      status: 'draft',
      tag: row.tag,
      version: 1,
    })
    if (prices.length > 0) {
      await tx.insert(schema.cratePrice).values(
        prices.map((price) => ({
          crateId: cloneId,
          currency: price.currency,
          price: price.price,
        })),
      )
    }
    await tx.insert(schema.crateRevision).values({
      crateId: cloneId,
      id: cloneRevisionId,
      items: revision.items.map((item) => ({ ...item, id: randomUUID() })),
      rtpBps: revision.rtpBps,
      version: 1,
    })
  })
  return caseDetail(db, cloneId)
}

export async function listRevisions(db: Db, caseId: string) {
  await requireCase(db, caseId)
  const rows = await db.query.crateRevision.findMany({
    orderBy: [desc(schema.crateRevision.version)],
    where: eq(schema.crateRevision.crateId, caseId),
  })
  return { items: rows.map(revisionRecord) }
}
