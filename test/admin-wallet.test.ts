import { describe, expect, it } from 'vitest'

import { walletTransactionSemantics } from '@/modules/admin/wallet'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

function input(
  overrides: Partial<Parameters<typeof walletTransactionSemantics>[0]> = {},
) {
  return {
    amount: '1',
    costType: 'none' as const,
    direction: 'credit' as const,
    ...overrides,
  }
}

describe(walletTransactionSemantics, () => {
  it('classifies a plain real-money credit as a deposit', () => {
    expect(walletTransactionSemantics(input(), 'real')).toStrictEqual({
      reason: undefined,
      referenceType: WALLET_REFERENCES.deposit,
    })
  })

  it('classifies an operator expense as platform cost', () => {
    expect(
      walletTransactionSemantics(
        input({ costType: 'expense', reason: 'promotion payout' }),
        'real',
      ),
    ).toStrictEqual({
      reason: 'promotion payout',
      referenceType: WALLET_REFERENCES.expense,
    })
  })

  it('classifies debits and virtual funding as adjustments', () => {
    expect(
      walletTransactionSemantics(
        input({ direction: 'debit', reason: 'chargeback correction' }),
        'real',
      ).referenceType,
    ).toBe(WALLET_REFERENCES.adminAdjust)
    expect(
      walletTransactionSemantics(
        input({ reason: 'demo account funding' }),
        'virtual',
      ).referenceType,
    ).toBe(WALLET_REFERENCES.adminAdjust)
  })

  it('requires a reason for debits, expenses, and virtual funding', () => {
    expect(() =>
      walletTransactionSemantics(input({ direction: 'debit' }), 'real'),
    ).toThrow('A reason is required')
    expect(() =>
      walletTransactionSemantics(input({ costType: 'expense' }), 'real'),
    ).toThrow('A reason is required')
    expect(() => walletTransactionSemantics(input(), 'virtual')).toThrow(
      'A reason is required',
    )
  })

  it('rejects invalid expense funding', () => {
    expect(() =>
      walletTransactionSemantics(
        input({
          costType: 'expense',
          direction: 'debit',
          reason: 'invalid',
        }),
        'real',
      ),
    ).toThrow('Expense funding must be a credit')
    expect(() =>
      walletTransactionSemantics(
        input({ costType: 'expense', reason: 'invalid' }),
        'virtual',
      ),
    ).toThrow('Virtual accounts can only be funded')
  })
})
