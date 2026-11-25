import { createHash, randomBytes } from 'node:crypto'

import type { caseBattleSettings } from '@/db/schema'

import {
  BATTLE_MODES,
  BATTLE_ROUND_DURATION_MS,
  BATTLE_VISIBILITIES,
  BATTLE_WAITING_TIMEOUT_MS,
} from './engine'
import type { BattleMode, BattleStatus, BattleVisibility } from './engine'

export const BATTLE_PRODUCT = 'case_battle'

export interface BattleSettings {
  allowedModes: BattleMode[]
  botEnabled: boolean
  lobbySeederCrateSlugs: string[]
  lobbySeederRooms: number
  maxRounds: number
  maxSlots: number
  publicEnabled: boolean
  rakeBps: number
  roundDurationMs: number
  spectatorsEnabled: boolean
  waitingTimeoutMs: number
}

export const DEFAULT_BATTLE_SETTINGS: BattleSettings = {
  allowedModes: [...BATTLE_MODES],
  botEnabled: false,
  lobbySeederCrateSlugs: [],
  lobbySeederRooms: 0,
  maxRounds: 10,
  maxSlots: 6,
  publicEnabled: true,
  rakeBps: 0,
  roundDurationMs: BATTLE_ROUND_DURATION_MS,
  spectatorsEnabled: true,
  waitingTimeoutMs: BATTLE_WAITING_TIMEOUT_MS,
}

export function isBattleMode(value: string): value is BattleMode {
  return BATTLE_MODES.some((mode) => mode === value)
}

export function isBattleVisibility(value: string): value is BattleVisibility {
  return BATTLE_VISIBILITIES.some((visibility) => visibility === value)
}

export function isBattleStatus(value: string): value is BattleStatus {
  return (
    value === 'waiting' ||
    value === 'locked' ||
    value === 'in_progress' ||
    value === 'settled' ||
    value === 'cancelled'
  )
}

export function battleClientSeed(seatSeeds: string[]) {
  return createHash('sha256').update(seatSeeds.join(':')).digest('hex')
}

export function battlePlayerSeed() {
  return randomBytes(16).toString('hex')
}

export function battleInviteToken() {
  return randomBytes(24).toString('hex')
}

export function battleRoom(battleId: string) {
  return `battle:${battleId}`
}

export function battleSettings(
  row: typeof caseBattleSettings.$inferSelect,
): BattleSettings {
  return {
    allowedModes: row.allowedModes.filter(isBattleMode),
    botEnabled: row.botEnabled,
    lobbySeederCrateSlugs: row.lobbySeederCrateSlugs,
    lobbySeederRooms: row.lobbySeederRooms,
    maxRounds: row.maxRounds,
    maxSlots: row.maxSlots,
    publicEnabled: row.publicEnabled,
    rakeBps: row.rakeBps,
    roundDurationMs: row.roundDurationMs,
    spectatorsEnabled: row.spectatorsEnabled,
    waitingTimeoutMs: row.waitingTimeoutMs,
  }
}
