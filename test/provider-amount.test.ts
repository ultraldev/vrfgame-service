import { describe, expect, it } from 'vitest'

import { toProviderAmount } from '@/modules/payments/providers/zeffra/client'

describe(toProviderAmount, () => {
  it('converts minor units to the exact provider decimal value', () => {
    expect(toProviderAmount(1n)).toBe(0.01)
    expect(toProviderAmount(1250n)).toBe(12.5)
    expect(toProviderAmount(100_000n)).toBe(1000)
  })

  it('rejects amounts a JSON number cannot represent exactly', () => {
    // 2^53 + 1 minor units would round on the wire, so the request must fail
    // instead of asking the provider for a different amount than the ledger.
    expect(() =>
      toProviderAmount(BigInt(Number.MAX_SAFE_INTEGER) + 100n),
    ).toThrow('Fiat order amount exceeds the provider safe range')
  })
})
