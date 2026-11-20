import { isRecord } from '@/lib/object'

export const SOCKET_EVENTS = {
  battleChanged: 'battle:changed',
  battleLobbyChanged: 'battle:lobby_changed',
  battleSnapshot: 'battle:snapshot',
  battleUnwatch: 'battle:unwatch',
  battleWatch: 'battle:watch',
  bet: 'crash:bet',
  betCancelled: 'crash:bet_cancelled',
  betPlaced: 'crash:bet_placed',
  cancel: 'crash:cancel',
  cashout: 'crash:cashout',
  connected: 'connected',
  getSnapshot: 'crash:get_snapshot',
  multiplier: 'crash:multiplier',
  nextRound: 'crash:next_round',
  phase: 'crash:phase',
  ping: 'ping',
  pong: 'pong',
  roundCrashed: 'crash:round_crashed',
  roundStarted: 'crash:round_started',
  snapshot: 'crash:snapshot',
  walletBalanceUpdate: 'wallet:balance_update',
} as const

export const REALTIME_CHANNEL = 'vrfgame:realtime'

export interface RealtimeMessage {
  data: unknown
  event: string
  room?: string
  userId?: string
}

export function userChannel(userId: string) {
  return `user:${userId}`
}

/**
 * Redis is an external boundary: a stale or malformed message must be rejected
 * instead of being spread into Socket.IO with whatever shape it happens to have.
 */
export function parseRealtimeMessage(raw: string): RealtimeMessage | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(value)) {
    return null
  }
  const candidate = value
  if (typeof candidate.event !== 'string' || candidate.event.length === 0) {
    return null
  }
  if (candidate.userId !== undefined && typeof candidate.userId !== 'string') {
    return null
  }
  if (candidate.room !== undefined && typeof candidate.room !== 'string') {
    return null
  }
  return {
    data: candidate.data,
    event: candidate.event,
    ...(typeof candidate.room === 'string' ? { room: candidate.room } : {}),
    ...(typeof candidate.userId === 'string'
      ? { userId: candidate.userId }
      : {}),
  }
}
