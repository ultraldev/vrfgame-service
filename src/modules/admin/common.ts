import * as z from 'zod'

export const AdminPageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export function pageOffset(page: number, pageSize: number) {
  return (page - 1) * pageSize
}

export function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

export const IsoDateRange = z.object({
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
})

export const DecimalAmount = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^\d+(?:\.\d+)?$/u)
