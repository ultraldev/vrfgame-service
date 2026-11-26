import { describe, expect, it } from 'vitest'

import {
  allocateShares,
  BATTLE_WINNER_TAKES_ALL_BPS,
  battleFormatLabel,
  battleNonce,
  battleTeamFormats,
  battleTeams,
  battleTeamsActive,
  isBattleFinal,
  isBattleJoinable,
  rankBattleSeats,
  settleBattlePot,
  settleTeamPot,
} from '@/modules/battle/engine'
import type { BattleSeatTotal } from '@/modules/battle/engine'

function seat(seatIndex: number, totalValue: bigint): BattleSeatTotal {
  return { seat: seatIndex, totalValue }
}

describe('battle formatting helpers', () => {
  it('builds team formats from the configured slot cap', () => {
    expect(battleTeamFormats(6)).toStrictEqual([
      { label: '2v2', slotCount: 4, teamSize: 2 },
      { label: '2v2v2', slotCount: 6, teamSize: 2 },
      { label: '3v3', slotCount: 6, teamSize: 3 },
    ])
  })

  it('keeps raw seat counts when no team layout is possible', () => {
    expect(battleFormatLabel(0, 4)).toBe('4')
    expect(battleFormatLabel(3, 4)).toBe('4')
    expect(battleFormatLabel(3, 6)).toBe('3v3')
  })

  it('groups ordered seats only when at least two teams exist', () => {
    expect(battleTeams([3, 0, 2, 1], 2)).toStrictEqual([
      [0, 1],
      [2, 3],
    ])
    expect(battleTeams([2, 0, 1], null)).toStrictEqual([[0], [1], [2]])
    expect(battleTeamsActive([0, 1], 2)).toBeFalsy()
    expect(battleTeamsActive([0, 1, 2, 3], 2)).toBeTruthy()
  })

  it('derives deterministic nonces from round, seat and slot count', () => {
    expect(battleNonce(0, 0, 4)).toBe(0)
    expect(battleNonce(2, 3, 4)).toBe(11)
  })

  it('only allows joins while a room is waiting', () => {
    expect(isBattleJoinable('waiting')).toBeTruthy()
    expect(isBattleJoinable('locked')).toBeFalsy()
    expect(isBattleFinal('settled')).toBeTruthy()
    expect(isBattleFinal('cancelled')).toBeTruthy()
    expect(isBattleFinal('in_progress')).toBeFalsy()
  })
})

describe(rankBattleSeats, () => {
  it('ranks standard mode from highest to lowest', () => {
    const ranked = rankBattleSeats(
      [seat(0, 500n), seat(1, 1200n), seat(2, 900n)],
      'standard',
    )

    expect(ranked.map(({ seat: seatIndex }) => seatIndex)).toStrictEqual([
      1, 2, 0,
    ])
    expect(ranked.map(({ rank }) => rank)).toStrictEqual([1, 2, 3])
  })

  it('ranks crazy mode from lowest to highest', () => {
    const ranked = rankBattleSeats(
      [seat(0, 500n), seat(1, 1200n), seat(2, 900n)],
      'crazy',
    )

    expect(ranked.map(({ seat: seatIndex }) => seatIndex)).toStrictEqual([
      0, 2, 1,
    ])
    expect(ranked.map(({ rank }) => rank)).toStrictEqual([1, 2, 3])
  })

  it('shares a rank on a tie and skips the next position', () => {
    const ranked = rankBattleSeats(
      [seat(0, 700n), seat(1, 700n), seat(2, 100n)],
      'standard',
    )

    expect(ranked.map(({ rank }) => rank)).toStrictEqual([1, 1, 3])
  })
})

describe(allocateShares, () => {
  it('uses cumulative flooring so the allocations sum exactly', () => {
    expect(allocateShares(100n, [3333, 3333, 3334])).toStrictEqual([
      33n,
      33n,
      34n,
    ])
  })

  it('leaves unclaimed basis points in the house remainder', () => {
    const allocations = allocateShares(1000n, [6000, 2000])

    expect(allocations).toStrictEqual([600n, 200n])
    expect(allocations.reduce((sum, value) => sum + value, 0n)).toBe(800n)
  })
})

describe(settleBattlePot, () => {
  it('pays the whole pot to the standard-mode winner', () => {
    const result = settleBattlePot({
      mode: 'standard',
      pot: 2000n,
      rakeBps: 0,
      sharesBps: BATTLE_WINNER_TAKES_ALL_BPS,
      totals: [seat(0, 800n), seat(1, 1500n)],
    })

    expect(result.payouts.get(1)).toBe(2000n)
    expect(result.payouts.get(0)).toBe(0n)
    expect(result.house).toBe(0n)
  })

  it('pays the lowest haul in crazy mode', () => {
    const result = settleBattlePot({
      mode: 'crazy',
      pot: 2000n,
      rakeBps: 0,
      sharesBps: BATTLE_WINNER_TAKES_ALL_BPS,
      totals: [seat(0, 800n), seat(1, 1500n)],
    })

    expect(result.payouts.get(0)).toBe(2000n)
    expect(result.payouts.get(1)).toBe(0n)
  })

  it('splits tied leaders and assigns an odd unit to the lowest seat', () => {
    const result = settleBattlePot({
      mode: 'standard',
      pot: 999n,
      rakeBps: 0,
      sharesBps: BATTLE_WINNER_TAKES_ALL_BPS,
      totals: [seat(0, 5n), seat(1, 5n)],
    })

    expect(result.payouts.get(0)).toBe(500n)
    expect(result.payouts.get(1)).toBe(499n)
    expect(result.house).toBe(0n)
  })

  it('takes rake before distributing shares', () => {
    const result = settleBattlePot({
      mode: 'standard',
      pot: 1000n,
      rakeBps: 500,
      sharesBps: BATTLE_WINNER_TAKES_ALL_BPS,
      totals: [seat(0, 900n), seat(1, 100n)],
    })

    expect(result.payouts.get(0)).toBe(950n)
    expect(result.house).toBe(50n)
  })

  it('accounts for every unit of the pot', () => {
    const cases = [
      { pot: 7n, rakeBps: 0, sharesBps: [10_000] },
      { pot: 1n, rakeBps: 250, sharesBps: [7000, 3000] },
      { pot: 123_457n, rakeBps: 137, sharesBps: [5000, 3000, 2000] },
      {
        pot: 999_999_999n,
        rakeBps: 1000,
        sharesBps: [3333, 3333, 3334],
      },
    ]

    for (const { pot, rakeBps, sharesBps } of cases) {
      const result = settleBattlePot({
        mode: 'standard',
        pot,
        rakeBps,
        sharesBps,
        totals: [seat(0, 30n), seat(1, 20n), seat(2, 10n)],
      })
      const paid = [...result.payouts.values()].reduce(
        (sum, value) => sum + value,
        0n,
      )

      expect(paid + result.house).toBe(pot)
      expect(result.house).toBeGreaterThanOrEqual(0n)
    }
  })
})

describe(settleTeamPot, () => {
  it('splits the pot evenly across the winning team', () => {
    const result = settleTeamPot({
      mode: 'standard',
      pot: 2001n,
      rakeBps: 0,
      teams: [
        [0, 1],
        [2, 3],
      ],
      totals: [seat(0, 800n), seat(1, 900n), seat(2, 100n), seat(3, 200n)],
    })

    expect(result.payouts.get(0)).toBe(1001n)
    expect(result.payouts.get(1)).toBe(1000n)
    expect(result.payouts.get(2)).toBe(0n)
    expect(result.payouts.get(3)).toBe(0n)
    expect(result.house).toBe(0n)
  })

  it('lets the lowest team win in crazy mode', () => {
    const result = settleTeamPot({
      mode: 'crazy',
      pot: 2000n,
      rakeBps: 0,
      teams: [
        [0, 1],
        [2, 3],
      ],
      totals: [seat(0, 800n), seat(1, 900n), seat(2, 100n), seat(3, 200n)],
    })

    expect(result.payouts.get(2)).toBe(1000n)
    expect(result.payouts.get(3)).toBe(1000n)
    expect(result.rankedTeams.map(({ rank }) => rank)).toStrictEqual([1, 2])
  })

  it('splits a tied top between every rank-one team', () => {
    const result = settleTeamPot({
      mode: 'standard',
      pot: 1001n,
      rakeBps: 0,
      teams: [
        [0, 1],
        [2, 3],
      ],
      totals: [seat(0, 500n), seat(1, 500n), seat(2, 500n), seat(3, 500n)],
    })

    expect(result.payouts.get(0)).toBe(251n)
    expect(result.payouts.get(1)).toBe(250n)
    expect(result.payouts.get(2)).toBe(250n)
    expect(result.payouts.get(3)).toBe(250n)
    expect(result.house).toBe(0n)
  })

  it('leaves the pot with the house when no team can win', () => {
    const result = settleTeamPot({
      mode: 'standard',
      pot: 500n,
      rakeBps: 0,
      teams: [[]],
      totals: [],
    })

    expect(result.payouts.size).toBe(0)
    expect(result.house).toBe(500n)
  })
})
