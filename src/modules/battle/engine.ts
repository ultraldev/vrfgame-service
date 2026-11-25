export const BATTLE_MODES = ['standard', 'crazy'] as const
export type BattleMode = (typeof BATTLE_MODES)[number]

export const BATTLE_TEAM_SIZES = [2, 3] as const
export type BattleTeamSize = (typeof BATTLE_TEAM_SIZES)[number]

export const BATTLE_STATUSES = [
  'waiting',
  'locked',
  'in_progress',
  'settled',
  'cancelled',
] as const
export type BattleStatus = (typeof BATTLE_STATUSES)[number]

export const BATTLE_VISIBILITIES = ['public', 'private'] as const
export type BattleVisibility = (typeof BATTLE_VISIBILITIES)[number]

export const BATTLE_MIN_SLOTS = 2
export const BATTLE_MAX_SLOTS = 6
export const BATTLE_MIN_ROUNDS = 1
export const BATTLE_MAX_ROUNDS = 30
export const BATTLE_MIN_SEATS = 2
export const BATTLE_ROUND_DURATION_MS = 3600
export const BATTLE_WAITING_TIMEOUT_MS = 10 * 60 * 1000
export const BATTLE_WINNER_TAKES_ALL_BPS = [10_000] as const

const BPS_DENOMINATOR = 10_000n

export interface BattleTeamFormat {
  label: string
  slotCount: number
  teamSize: BattleTeamSize
}

export interface BattleSeatTotal {
  seat: number
  totalValue: bigint
}

export interface RankedSeat extends BattleSeatTotal {
  rank: number
}

export interface BattleSettlement {
  house: bigint
  payouts: Map<number, bigint>
  ranked: RankedSeat[]
}

export interface RankedTeam {
  rank: number
  seats: number[]
  value: bigint
}

export interface TeamSettlement {
  house: bigint
  payouts: Map<number, bigint>
  rankedTeams: RankedTeam[]
}

export function isBattleFinal(status: BattleStatus) {
  return status === 'settled' || status === 'cancelled'
}

export function isBattleJoinable(status: BattleStatus) {
  return status === 'waiting'
}

export function battleFormatLabel(teamSize: number, slotCount: number) {
  if (teamSize <= 0 || slotCount % teamSize !== 0) {
    return String(slotCount)
  }
  return Array.from({ length: slotCount / teamSize }, () => teamSize).join('v')
}

export function battleTeamFormats(maxSlots: number) {
  const formats: BattleTeamFormat[] = []
  for (const teamSize of BATTLE_TEAM_SIZES) {
    for (
      let slotCount = teamSize * 2;
      slotCount <= maxSlots;
      slotCount += teamSize
    ) {
      formats.push({
        label: battleFormatLabel(teamSize, slotCount),
        slotCount,
        teamSize,
      })
    }
  }
  return formats
}

export function battleTeams(seats: number[], teamSize?: number | null) {
  const ordered = [...seats].toSorted((left, right) => left - right)
  if (!teamSize || teamSize <= 0) {
    return ordered.map((seat) => [seat])
  }
  const teams: number[][] = []
  for (let index = 0; index < ordered.length; index += teamSize) {
    teams.push(ordered.slice(index, index + teamSize))
  }
  return teams
}

export function battleTeamsActive(
  seats: number[],
  teamSize: number | null | undefined,
) {
  return Boolean(teamSize && seats.length >= teamSize * 2)
}

export function battleNonce(
  roundIndex: number,
  seat: number,
  slotCount: number,
) {
  return roundIndex * slotCount + seat
}

export function rankBattleSeats(totals: BattleSeatTotal[], mode: BattleMode) {
  const lowestWins = mode === 'crazy'
  const scored = totals
    .map(({ seat, totalValue }) => ({ seat, totalValue }))
    .toSorted((left, right) => {
      if (left.totalValue === right.totalValue) {
        return left.seat - right.seat
      }
      const leftFirst = lowestWins
        ? left.totalValue < right.totalValue
        : left.totalValue > right.totalValue
      return leftFirst ? -1 : 1
    })

  const ranked: RankedSeat[] = []
  let rank = 0
  let previous: bigint | null = null
  for (const [index, entry] of scored.entries()) {
    if (previous === null || entry.totalValue !== previous) {
      rank = index + 1
      previous = entry.totalValue
    }
    ranked.push({ ...entry, rank })
  }
  return ranked
}

export function allocateShares(total: bigint, sharesBps: readonly number[]) {
  if (total <= 0n) {
    return sharesBps.map(() => 0n)
  }

  const allocations: bigint[] = []
  let cumulativeBps = 0n
  let allocatedSoFar = 0n
  for (const share of sharesBps) {
    cumulativeBps += BigInt(Math.max(0, Math.trunc(share)))
    const upTo = (total * cumulativeBps) / BPS_DENOMINATOR
    allocations.push(upTo - allocatedSoFar)
    allocatedSoFar = upTo
  }
  return allocations
}

export function settleBattlePot(input: {
  mode: BattleMode
  pot: bigint
  rakeBps: number
  sharesBps: readonly number[]
  totals: BattleSeatTotal[]
}): BattleSettlement {
  const { mode, pot, rakeBps, sharesBps, totals } = input
  const ranked = rankBattleSeats(totals, mode)
  const payouts = new Map(ranked.map(({ seat }) => [seat, 0n]))
  if (pot <= 0n || ranked.length === 0) {
    return { house: pot > 0n ? pot : 0n, payouts, ranked }
  }

  const rake =
    (pot * BigInt(Math.max(0, Math.trunc(rakeBps)))) / BPS_DENOMINATOR
  const distributable = pot - rake
  const allocations = allocateShares(
    distributable,
    sharesBps.slice(0, ranked.length),
  )

  let distributed = 0n
  let index = 0
  while (index < ranked.length) {
    const { rank } = ranked[index]
    let end = index
    while (end + 1 < ranked.length && ranked[end + 1].rank === rank) {
      end += 1
    }

    const groupSize = BigInt(end - index + 1)
    const pooled = allocations
      .slice(index, end + 1)
      .reduce((sum, value) => sum + value, 0n)
    const each = pooled / groupSize
    let remainder = pooled % groupSize
    for (let seatIndex = index; seatIndex <= end; seatIndex += 1) {
      let amount = each
      if (remainder > 0n) {
        amount += 1n
        remainder -= 1n
      }
      payouts.set(ranked[seatIndex].seat, amount)
      distributed += amount
    }
    index = end + 1
  }

  return { house: pot - distributed, payouts, ranked }
}

export function settleTeamPot(input: {
  mode: BattleMode
  pot: bigint
  rakeBps: number
  teams: number[][]
  totals: BattleSeatTotal[]
}): TeamSettlement {
  const { mode, pot, rakeBps, teams, totals } = input
  const bySeat = new Map(
    totals.map(({ seat, totalValue }) => [seat, totalValue]),
  )
  const fundedTeams = teams.filter((seats) => seats.length > 0)
  const scored = fundedTeams
    .map((seats) => ({
      seats,
      value: seats.reduce((sum, seat) => sum + (bySeat.get(seat) ?? 0n), 0n),
    }))
    .toSorted((left, right) => {
      if (left.value === right.value) {
        return 0
      }
      const leftFirst =
        mode === 'crazy' ? left.value < right.value : left.value > right.value
      return leftFirst ? -1 : 1
    })

  const rankedTeams: RankedTeam[] = []
  let rank = 0
  let previous: bigint | null = null
  for (const [index, team] of scored.entries()) {
    if (previous === null || team.value !== previous) {
      rank = index + 1
      previous = team.value
    }
    rankedTeams.push({ ...team, rank })
  }

  const payouts = new Map<number, bigint>()
  for (const team of rankedTeams) {
    for (const seat of team.seats) {
      payouts.set(seat, 0n)
    }
  }
  if (pot <= 0n || rankedTeams.length === 0) {
    return { house: pot > 0n ? pot : 0n, payouts, rankedTeams }
  }

  const winners = rankedTeams
    .filter((team) => team.rank === 1)
    .flatMap((team) => team.seats)
    .toSorted((left, right) => left - right)
  if (winners.length === 0) {
    return { house: pot, payouts, rankedTeams }
  }

  const rake =
    (pot * BigInt(Math.max(0, Math.trunc(rakeBps)))) / BPS_DENOMINATOR
  const distributable = pot - rake
  const each = distributable / BigInt(winners.length)
  let remainder = distributable % BigInt(winners.length)
  let distributed = 0n
  for (const seat of winners) {
    let amount = each
    if (remainder > 0n) {
      amount += 1n
      remainder -= 1n
    }
    payouts.set(seat, amount)
    distributed += amount
  }

  return { house: pot - distributed, payouts, rankedTeams }
}
