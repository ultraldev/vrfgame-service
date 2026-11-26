import { build } from '@test/helper'
import { describe, expect, it, vi } from 'vitest'

function session() {
  return {
    session: {
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      id: 'session-1',
      token: 'token-1',
      updatedAt: new Date(),
      userId: 'player-user',
    },
    user: {
      banExpires: null,
      banned: false,
      createdAt: new Date(),
      email: 'player@test.local',
      emailVerified: true,
      id: 'player-user',
      image: null,
      name: 'Player',
      role: 'user',
      updatedAt: new Date(),
    },
  }
}

const UPLOAD_ID = '00000000-0000-4000-8000-000000000001'

describe('avatar routes', () => {
  it('requires authentication', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject({
      body: { uploadId: UPLOAD_ID },
      method: 'PUT',
      url: '/api/v1/users/avatar',
    })

    expect(response.statusCode).toBe(401)
  })

  it('validates the upload id', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)

    const response = await app.inject({
      body: { uploadId: 'not-a-uuid' },
      method: 'PUT',
      url: '/api/v1/users/avatar',
    })

    expect(response.statusCode).toBe(400)
  })

  it('does not attach uploads owned by another user', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)
    vi.spyOn(app.db.query.mediaUpload, 'findFirst').mockResolvedValue(undefined)

    const response = await app.inject({
      body: { uploadId: UPLOAD_ID },
      method: 'PUT',
      url: '/api/v1/users/avatar',
    })

    expect(response.statusCode).toBe(404)
  })
})

describe('user password routes', () => {
  it('sets an initial password through Better Auth', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)
    const setPassword = vi
      .spyOn(app.auth.api, 'setPassword')
      .mockResolvedValue({ status: true })

    const response = await app.inject({
      body: { newPassword: 'new-password-123' },
      method: 'POST',
      url: '/api/v1/users/password/rotations',
    })

    expect(response.statusCode).toBe(204)
    expect(response.body).toBe('')
    expect(setPassword).toHaveBeenCalledOnce()
  })

  it('rejects too-short passwords before calling Better Auth', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)
    const setPassword = vi.spyOn(app.auth.api, 'setPassword')

    const response = await app.inject({
      body: { newPassword: 'short' },
      method: 'POST',
      url: '/api/v1/users/password/rotations',
    })

    expect(response.statusCode).toBe(400)
    expect(setPassword).not.toHaveBeenCalled()
  })

  it('maps Better Auth password errors to a bad request', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(session() as never)
    vi.spyOn(app.auth.api, 'setPassword').mockRejectedValue(
      Object.assign(new Error('Password already set'), { statusCode: 400 }),
    )

    const response = await app.inject({
      body: { newPassword: 'new-password-123' },
      method: 'POST',
      url: '/api/v1/users/password/rotations',
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ message: 'Password already set' })
  })
})
