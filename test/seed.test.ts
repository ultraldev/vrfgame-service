import { describe, expect, it } from 'vitest'

import { adminSeedCredentials } from '@/db/seed'

describe(adminSeedCredentials, () => {
  it('uses development credentials outside production', () => {
    expect(adminSeedCredentials({ nodeEnv: 'development' })).toStrictEqual({
      email: 'dev@example.com',
      password: 'Password@123',
    })
  })

  it('does not create a default admin in production', () => {
    expect(adminSeedCredentials({ nodeEnv: 'production' })).toBeNull()
  })

  it('requires an explicit complete credential pair in production', () => {
    expect(
      adminSeedCredentials({
        adminEmail: 'ops@example.com',
        adminPassword: 'a-secure-password',
        nodeEnv: 'production',
      }),
    ).toStrictEqual({
      email: 'ops@example.com',
      password: 'a-secure-password',
    })
    expect(() =>
      adminSeedCredentials({
        adminEmail: 'ops@example.com',
        nodeEnv: 'production',
      }),
    ).toThrow('must be configured together')
  })

  it('rejects short explicit admin passwords', () => {
    expect(() =>
      adminSeedCredentials({
        adminEmail: 'ops@example.com',
        adminPassword: 'short',
        nodeEnv: 'production',
      }),
    ).toThrow('at least 12 characters')
  })
})
