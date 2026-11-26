import { build } from '@test/helper'
import { describe, expect, it, vi } from 'vitest'

import { processUploadImage } from '@/modules/uploads/image'
import { cleanupExpiredUploads } from '@/modules/uploads/service'
import type { Storage } from '@/plugins/storage'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const MULTIPART_BOUNDARY = '----vrfgame-upload-test'

function multipartFile(
  body: Buffer,
  contentType = 'image/png',
  fieldname = 'file',
) {
  return Buffer.concat([
    Buffer.from(
      `--${MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="${fieldname}"; filename="image.png"\r\nContent-Type: ${contentType}\r\n\r\n`,
    ),
    body,
    Buffer.from(`\r\n--${MULTIPART_BOUNDARY}--\r\n`),
  ])
}

function uploadRequest(url: string, body: Buffer) {
  return {
    headers: {
      'content-type': `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
    },
    method: 'POST' as const,
    payload: body,
    url,
  }
}

function session(role: 'admin' | 'user') {
  return {
    session: {
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      id: 'session-1',
      token: 'token-1',
      updatedAt: new Date(),
      userId: `${role}-user`,
    },
    user: {
      banExpires: null,
      banned: false,
      createdAt: new Date(),
      email: `${role}@test.local`,
      emailVerified: true,
      id: `${role}-user`,
      image: null,
      name: role,
      role,
      updatedAt: new Date(),
    },
  }
}

describe(processUploadImage, () => {
  it('converts a raster image to a square avatar WebP', async () => {
    const image = await processUploadImage(PNG_1X1, 'avatar')

    expect(image).toMatchObject({
      contentType: 'image/webp',
      height: 512,
      width: 512,
    })
    expect(image.body.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(image.checksumSha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(image.size).toBe(image.body.length)
  })

  it('rejects non-image data', async () => {
    await expect(
      processUploadImage(Buffer.from('not an image'), 'avatar'),
    ).rejects.toMatchObject({ statusCode: 415 })
  })

  it('rejects SVG uploads for user avatars', async () => {
    await expect(
      processUploadImage(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
        ),
        'avatar',
      ),
    ).rejects.toMatchObject({ statusCode: 415 })
  })

  it('rasterizes safe admin SVG instead of publishing SVG bytes', async () => {
    const image = await processUploadImage(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
      ),
      'admin',
    )

    expect(image.contentType).toBe('image/webp')
    expect(image.body.subarray(0, 4).toString('ascii')).toBe('RIFF')
  })

  it('rejects unsafe SVG content instead of publishing it', async () => {
    await expect(
      processUploadImage(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        ),
        'admin',
      ),
    ).rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('upload routes', () => {
  it('requires authentication', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(null)

    const response = await app.inject(
      uploadRequest('/api/v1/uploads?purpose=avatar', multipartFile(PNG_1X1)),
    )

    expect(response.statusCode).toBe(401)
  })

  it('rejects unknown upload purposes', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      session('user') as never,
    )

    const response = await app.inject(
      uploadRequest('/api/v1/uploads?purpose=unknown', multipartFile(PNG_1X1)),
    )

    expect(response.statusCode).toBe(400)
  })

  it('reserves admin uploads for admins', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      session('user') as never,
    )

    const response = await app.inject(
      uploadRequest('/api/v1/uploads?purpose=admin', multipartFile(PNG_1X1)),
    )

    expect(response.statusCode).toBe(403)
  })

  it('stores validated image bytes and creates the upload record', async () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('R2_ACCESS_KEY_ID', 'test-access-key')
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'test-secret-key')
    vi.stubEnv('R2_CDN_BUCKET', 'test-bucket')
    vi.stubEnv('R2_PUBLIC_URL', 'https://assets.test.local')
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      session('user') as never,
    )
    const putObject = vi
      .spyOn(app.storage, 'putObject')
      .mockResolvedValue(undefined)
    const createdAt = new Date('2026-01-01T00:00:00.000Z')
    const insertedRow = {
      byteSize: 123,
      checksumSha256: 'a'.repeat(64),
      contentType: 'image/webp',
      createdAt,
      height: 512,
      id: 'upload-1',
      purpose: 'avatar',
      status: 'ready',
      storageKey: 'media/avatar/upload-1.webp',
      updatedAt: createdAt,
      userId: 'user-user',
      width: 512,
    }
    const returning = vi
      .fn<() => Promise<(typeof insertedRow)[]>>()
      .mockResolvedValue([insertedRow])
    const values = vi
      .fn<
        (value: Record<string, unknown>) => {
          returning: typeof returning
        }
      >()
      .mockReturnValue({ returning })
    vi.spyOn(app.db, 'insert').mockReturnValue({ values } as never)

    const response = await app.inject(
      uploadRequest('/api/v1/uploads?purpose=avatar', multipartFile(PNG_1X1)),
    )

    expect(response.statusCode).toBe(201)
    expect(putObject).toHaveBeenCalledWith(
      expect.objectContaining({
        contentType: 'image/webp',
        key: expect.stringMatching(/^media\/avatar\/[0-9a-f-]+\.webp$/u),
      }),
    )
    expect(response.json()).toMatchObject({
      contentType: 'image/webp',
      height: 512,
      id: 'upload-1',
      purpose: 'avatar',
      status: 'ready',
      width: 512,
    })
    vi.unstubAllEnvs()
  })

  it('validates file bytes rather than trusting the declared content type', async () => {
    const app = await build()
    vi.spyOn(app.auth.api, 'getSession').mockResolvedValue(
      session('admin') as never,
    )

    const response = await app.inject(
      uploadRequest(
        '/api/v1/uploads?purpose=admin',
        multipartFile(Buffer.from('plain text'), 'image/png'),
      ),
    )

    expect(response.statusCode).toBe(415)
  })
})

describe(cleanupExpiredUploads, () => {
  it('claims and removes an expired upload', async () => {
    const app = await build()
    const candidateLimit = vi
      .fn<() => Promise<{ id: string; status: string; storageKey: string }[]>>()
      .mockResolvedValue([
        { id: 'upload-1', status: 'ready', storageKey: 'media/avatar/1.webp' },
      ])
    const candidateOrderBy = vi
      .fn<() => { limit: typeof candidateLimit }>()
      .mockReturnValue({ limit: candidateLimit })
    const candidateWhere = vi
      .fn<() => { orderBy: typeof candidateOrderBy }>()
      .mockReturnValue({ orderBy: candidateOrderBy })
    const candidateFrom = vi
      .fn<() => { where: typeof candidateWhere }>()
      .mockReturnValue({ where: candidateWhere })
    vi.spyOn(app.db, 'select').mockReturnValue({ from: candidateFrom } as never)

    const updateReturning = vi
      .fn<() => Promise<{ storageKey: string }[]>>()
      .mockResolvedValue([{ storageKey: 'media/avatar/1.webp' }])
    const updateWhere = vi
      .fn<() => { returning: typeof updateReturning }>()
      .mockReturnValue({ returning: updateReturning })
    const updateSet = vi
      .fn<() => { where: typeof updateWhere }>()
      .mockReturnValue({ where: updateWhere })
    vi.spyOn(app.db, 'update').mockReturnValue({ set: updateSet } as never)

    const deleteReturning = vi
      .fn<() => Promise<{ id: string }[]>>()
      .mockResolvedValue([{ id: 'upload-1' }])
    const deleteWhere = vi
      .fn<() => { returning: typeof deleteReturning }>()
      .mockReturnValue({ returning: deleteReturning })
    vi.spyOn(app.db, 'delete').mockReturnValue({ where: deleteWhere } as never)

    const deleteObject = vi.fn<Storage['deleteObject']>().mockResolvedValue()
    const storage = {
      available: true,
      deleteObject,
      publicUrl: (key: string) => `https://assets.test.local/${key}`,
      putObject: vi.fn<Storage['putObject']>().mockResolvedValue(),
    } satisfies Storage
    const logger = { warn: vi.fn<() => void>() }

    const result = await cleanupExpiredUploads(
      app.db,
      storage,
      logger,
      new Date('2026-01-02T00:00:00.000Z'),
    )

    expect(result).toStrictEqual({ deleted: 1, failed: 0 })
    expect(deleteObject).toHaveBeenCalledWith('media/avatar/1.webp')
    expect(deleteReturning).toHaveBeenCalledOnce()
  })
})
