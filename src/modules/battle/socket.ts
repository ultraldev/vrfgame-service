import type { FastifyInstance } from 'fastify'

import type { AppSocket } from '@/lib/socket'
import { socketAckError } from '@/lib/socket'
import { SOCKET_EVENTS } from '@/lib/socket-events'

import { BattleWatchInput } from './schema'
import { getBattle } from './service'
import { battleRoom } from './util'

type Ack = (response: unknown) => void

export function registerBattleSocket(fastify: FastifyInstance) {
  const io = fastify.io
  if (!io) {
    return
  }

  io.on('connection', (client: AppSocket) => {
    client.on(SOCKET_EVENTS.battleWatch, async (body: unknown, ack: Ack) => {
      try {
        const parsed = BattleWatchInput.safeParse(body)
        if (!parsed.success) {
          ack({
            error: {
              code: 'ValidationError',
              message: 'Invalid battle watch input',
            },
            ok: false,
          })
          return
        }
        const snapshot = await getBattle(
          fastify.db,
          fastify.config,
          parsed.data.battleId,
          client.data.session?.user.id,
          parsed.data.inviteToken,
        )
        await client.join(battleRoom(parsed.data.battleId))
        client.emit(SOCKET_EVENTS.battleSnapshot, snapshot)
        ack({ data: snapshot, ok: true })
      } catch (error) {
        ack(socketAckError(error))
      }
    })

    client.on(SOCKET_EVENTS.battleUnwatch, async (body: unknown, ack: Ack) => {
      try {
        const parsed = BattleWatchInput.safeParse(body)
        if (!parsed.success) {
          ack({
            error: {
              code: 'ValidationError',
              message: 'Invalid battle watch input',
            },
            ok: false,
          })
          return
        }
        await client.leave(battleRoom(parsed.data.battleId))
        ack({ data: { battleId: parsed.data.battleId }, ok: true })
      } catch (error) {
        ack(socketAckError(error))
      }
    })
  })
}
