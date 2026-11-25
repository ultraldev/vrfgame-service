import * as z from 'zod'

export const AcquisitionTouchInput = z.object({
  channelId: z.string().trim().min(1).max(64),
  fbc: z.string().trim().min(1).max(512).optional(),
  fbp: z.string().trim().min(1).max(512).optional(),
})

export const AcquisitionTouchResult = z.object({
  channelId: z.string(),
  ok: z.literal(true),
})

z.globalRegistry.add(AcquisitionTouchResult, {
  id: 'AcquisitionTouchResult',
})
