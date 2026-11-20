import type { FastifyInstance } from 'fastify'

import { registerBattleSocket } from '@/modules/battle/socket'
import { registerCrashSocket } from '@/modules/game/crash/socket'

export function registerRealtime(fastify: FastifyInstance) {
  registerBattleSocket(fastify)
  registerCrashSocket(fastify)
}
