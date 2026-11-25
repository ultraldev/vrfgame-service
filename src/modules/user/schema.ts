import * as z from 'zod'

export const UpdateUserAvatarInput = z.object({
  uploadId: z.uuid(),
})

export const ChangeUserPasswordInput = z.object({
  newPassword: z.string().min(8).max(128),
})

export const UpdateUserPreferencesInput = z.object({
  currency: z.string().trim().min(1).max(16),
})

export const UserPreferences = z.object({
  currency: z.string().nullable(),
})

export const UserAvatar = z.object({
  image: z.url(),
  uploadId: z.string(),
})

z.globalRegistry.add(UserAvatar, { id: 'UserAvatar' })
z.globalRegistry.add(UserPreferences, { id: 'UserPreferences' })
