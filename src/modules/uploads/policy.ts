import type { FitEnum } from 'sharp'

export const UPLOAD_PURPOSES = ['avatar', 'admin'] as const

export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number]

export interface UploadPolicy {
  adminOnly: boolean
  allowedInputTypes: ReadonlySet<string>
  fit: keyof FitEnum
  maxDimension: number
  objectPrefix: string
  withoutEnlargement: boolean
}

const AVATAR_INPUT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const ADMIN_INPUT_TYPES = new Set([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/svg+xml',
  'image/webp',
])

export const UPLOAD_POLICIES: Record<UploadPurpose, UploadPolicy> = {
  admin: {
    adminOnly: true,
    allowedInputTypes: ADMIN_INPUT_TYPES,
    fit: 'inside',
    maxDimension: 2048,
    objectPrefix: 'admin',
    withoutEnlargement: true,
  },
  avatar: {
    adminOnly: false,
    allowedInputTypes: AVATAR_INPUT_TYPES,
    fit: 'cover',
    maxDimension: 512,
    objectPrefix: 'avatar',
    withoutEnlargement: false,
  },
}

export function isUploadPurpose(value: string): value is UploadPurpose {
  return UPLOAD_PURPOSES.some((purpose) => purpose === value)
}
