import type { BattleMode, BattleStatus, BattleVisibility } from './engine'
import { isBattleMode, isBattleStatus, isBattleVisibility } from './util'

export function assertBattleMode(value: string): asserts value is BattleMode {
  if (!isBattleMode(value)) {
    throw new Error(`Unsupported battle mode: ${value}`)
  }
}

export function assertBattleStatus(
  value: string,
): asserts value is BattleStatus {
  if (!isBattleStatus(value)) {
    throw new Error(`Unsupported battle status: ${value}`)
  }
}

export function assertBattleVisibility(
  value: string,
): asserts value is BattleVisibility {
  if (!isBattleVisibility(value)) {
    throw new Error(`Unsupported battle visibility: ${value}`)
  }
}
