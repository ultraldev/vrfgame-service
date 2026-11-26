import { describe, expect, it, vi } from 'vitest'

import { loadConfig } from '@/lib/config'
import { createEmailService } from '@/lib/email'
import type { EmailTransport } from '@/lib/email'

function config(withEmail = true) {
  return loadConfig({
    BETTER_AUTH_SECRET: 'test-secret',
    BETTER_AUTH_URL: 'http://localhost:8000',
    DATABASE_URL: 'postgresql://localhost/vrfgame',
    ...(withEmail
      ? {
          EMAIL_FROM: 'VRF Game <test@example.com>',
          RESEND_API_KEY: 'resend-key',
        }
      : {}),
    REDIS_URL: 'redis://localhost:6379',
    TRUSTED_ORIGINS: 'http://localhost:3000',
  })
}

function transport() {
  return {
    send: vi.fn<EmailTransport['send']>().mockResolvedValue({
      data: { id: 'email-1' },
      error: null,
      headers: null,
    }),
  } satisfies EmailTransport
}

describe('transactional email', () => {
  it('sends a rendered verification link', async () => {
    const email = transport()
    const service = createEmailService(config(), email)

    await service.sendVerificationEmail({
      email: 'player@example.com',
      name: 'Player',
      url: 'https://api.example.com/verify-email?token=token-1',
    })

    expect(email.send).toHaveBeenCalledOnce()
    expect(email.send.mock.calls[0]?.[0]).toMatchObject({
      from: 'VRF Game <test@example.com>',
      subject: 'Verify your email for VRF Game',
      to: 'player@example.com',
    })
    const payload = email.send.mock.calls[0]?.[0]
    expect(payload?.html).toContain('Verify your email')
    expect(payload?.html).toContain(
      'https://api.example.com/verify-email?token&#x3D;token-1',
    )
    expect(payload?.text).toContain(
      'https://api.example.com/verify-email?token=token-1',
    )
  })

  it('sends a rendered password reset link', async () => {
    const email = transport()
    const service = createEmailService(config(), email)

    await service.sendPasswordResetEmail({
      email: 'player@example.com',
      name: 'Player',
      url: 'https://api.example.com/reset-password/token-2',
    })

    const payload = email.send.mock.calls[0]?.[0]
    expect(payload?.subject).toBe('Reset your VRF Game password')
    expect(payload?.html).toContain(
      'https://api.example.com/reset-password/token-2',
    )
  })

  it('escapes user-controlled template values in HTML', async () => {
    const email = transport()
    const service = createEmailService(config(), email)

    await service.sendVerificationEmail({
      email: 'player@example.com',
      name: '<script>alert(1)</script>',
      url: 'https://api.example.com/verify-email?token=token-1',
    })

    const payload = email.send.mock.calls[0]?.[0]
    expect(payload?.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(payload?.html).not.toContain('<script>alert(1)</script>')
  })

  it('fails clearly when email is not configured', async () => {
    const service = createEmailService(config(false))

    await expect(
      service.sendVerificationEmail({
        email: 'player@example.com',
        name: 'Player',
        url: 'https://api.example.com/verify-email?token=token-1',
      }),
    ).rejects.toMatchObject({ statusCode: 503 })
  })
})
