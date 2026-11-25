import * as z from 'zod'

import { UPLOAD_PURPOSES } from './policy'

export const UploadPurpose = z.enum(UPLOAD_PURPOSES)

export const UploadQuery = z.object({
  purpose: UploadPurpose,
})

export const UploadParams = z.object({
  uploadId: z.uuid(),
})

export const Upload = z.object({
  contentType: z.literal('image/webp'),
  createdAt: z.iso.datetime(),
  height: z.number().int().positive(),
  id: z.string(),
  purpose: UploadPurpose,
  size: z.number().int().positive(),
  status: z.enum(['ready', 'attached', 'detached', 'deleting']),
  url: z.url(),
  width: z.number().int().positive(),
})

export type UploadResponse = z.infer<typeof Upload>

z.globalRegistry.add(Upload, { id: 'Upload' })
