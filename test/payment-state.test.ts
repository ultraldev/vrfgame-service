import { describe, expect, it } from 'vitest'

import {
  assertTransition,
  canTransition,
  isTerminalPaymentStatus,
  transitionSources,
} from '@/modules/payments/state'

describe('payment state machine', () => {
  it('never lets a terminal order move again', () => {
    const targets = [
      'creating',
      'pending',
      'pending_review',
      'queued',
      'submitting',
      'submit_unconfirmed',
      'processing',
      'pending_approval',
      'succeeded',
      'failed',
      'expired',
      'cancelled',
    ]
    for (const status of ['succeeded', 'failed', 'cancelled', 'expired']) {
      expect(isTerminalPaymentStatus(status)).toBeTruthy()
      for (const target of targets) {
        if (target === status) {
          continue
        }
        expect(canTransition('fiatOrder', status, target)).toBeFalsy()
      }
    }
  })

  it('rejects backwards crypto withdrawal transitions', () => {
    expect(
      canTransition('cryptoWithdrawal', 'succeeded', 'processing'),
    ).toBeFalsy()
    expect(
      canTransition('cryptoWithdrawal', 'processing', 'succeeded'),
    ).toBeTruthy()
    expect(
      canTransition('cryptoWithdrawal', 'submitting', 'processing'),
    ).toBeTruthy()
    expect(
      assertTransition('cryptoWithdrawal', 'processing', 'succeeded'),
    ).toBeUndefined()
    expect(() =>
      assertTransition('cryptoWithdrawal', 'succeeded', 'processing'),
    ).toThrow('Illegal cryptoWithdrawal transition: succeeded -> processing')
  })

  it('does not move deposits backwards after settlement', () => {
    expect(
      canTransition('cryptoDeposit', 'succeeded', 'processing'),
    ).toBeFalsy()
    expect(canTransition('cryptoDeposit', 'pending', 'processing')).toBeTruthy()
    // Expired deposits may still settle when funds arrive late.
    expect(canTransition('cryptoDeposit', 'expired', 'succeeded')).toBeTruthy()
  })

  it('exposes the legal predecessors used by guarded updates', () => {
    expect(transitionSources('cryptoDeposit', 'processing')).toStrictEqual([
      'creating',
      'expired',
      'pending',
      'processing',
    ])
    expect(transitionSources('cryptoWithdrawal', 'processing')).toStrictEqual([
      'pending_approval',
      'processing',
      'submit_unconfirmed',
      'submitting',
    ])
  })
})

describe('payment state machine idempotency', () => {
  it('allows repeated processing callbacks', () => {
    for (const kind of [
      'cryptoDeposit',
      'cryptoWithdrawal',
      'fiatOrder',
    ] as const) {
      expect(canTransition(kind, 'processing', 'processing')).toBeTruthy()
    }
  })

  it('keeps every provider-facing state reachable', () => {
    expect(
      canTransition('fiatOrder', 'pending_approval', 'processing'),
    ).toBeTruthy()
    expect(
      canTransition('fiatOrder', 'pending_approval', 'succeeded'),
    ).toBeTruthy()
    expect(
      canTransition('cryptoWithdrawal', 'pending_approval', 'succeeded'),
    ).toBeTruthy()
  })
})
