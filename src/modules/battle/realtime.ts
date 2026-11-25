import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import type { AppConfig } from '@/lib/config'
import { REALTIME_CHANNEL, SOCKET_EVENTS } from '@/lib/socket-events'

import { getRoomSnapshot } from './service'
import { battleRoom } from './util'

export async function publishBattleChanged(
  redis: Pick<Redis, 'publish'>,
  db: Db,
  config: AppConfig,
  logger: Pick<FastifyBaseLogger, 'warn'>,
  battleId: string,
) {
  try {
    const snapshot = await getRoomSnapshot(db, config, battleId)
    await redis.publish(
      REALTIME_CHANNEL,
      JSON.stringify({
        data: snapshot,
        event: SOCKET_EVENTS.battleChanged,
        room: battleRoom(battleId),
      }),
    )
  } catch (error) {
    logger.warn({ battleId, err: error }, 'Failed to publish battle update')
  }
}

export async function publishBattleLobbyChanged(
  redis: Pick<Redis, 'publish'>,
  logger: Pick<FastifyBaseLogger, 'warn'>,
) {
  try {
    await redis.publish(
      REALTIME_CHANNEL,
      JSON.stringify({
        data: { changedAt: new Date().toISOString() },
        event: SOCKET_EVENTS.battleLobbyChanged,
      }),
    )
  } catch (error) {
    logger.warn({ err: error }, 'Failed to publish battle lobby update')
  }
}
