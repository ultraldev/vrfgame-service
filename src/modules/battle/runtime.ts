import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import type { AppConfig } from '@/lib/config'
import { BackgroundJobs } from '@/lib/jobs'
import { redisLeaderLock } from '@/lib/leader'

import { publishBattleChanged, publishBattleLobbyChanged } from './realtime'
import {
  beginBattle,
  canSettleBattle,
  expireBattle,
  getBattleRecord,
  listExpiredWaitingBattleIds,
  listLockedBattleIds,
  listRunningBattleIds,
  revealDueRounds,
  seedLobbyRooms,
  settleBattle,
} from './service'

const TICK_MS = 500

export class BattleRuntime {
  private readonly config: AppConfig
  private readonly db: Db
  private readonly jobs: BackgroundJobs
  private readonly logger: FastifyBaseLogger
  private readonly redis: Redis
  private ticks = 0

  constructor(
    db: Db,
    redis: Redis,
    config: AppConfig,
    logger: FastifyBaseLogger,
  ) {
    this.config = config
    this.db = db
    this.logger = logger
    this.redis = redis
    this.jobs = new BackgroundJobs(redisLeaderLock(redis), logger, [
      {
        intervalMs: TICK_MS,
        leaderKey: 'battle:runtime:leader',
        name: 'battle:tick',
        run: () => this.tick(),
      },
    ])
  }

  async start() {
    await this.jobs.start()
    this.logger.info(
      { instanceId: this.jobs.instanceId },
      'Battle runtime ready',
    )
  }

  async stop() {
    await this.jobs.stop()
  }

  getStatuses() {
    return this.jobs.getStatuses()
  }

  private async tick() {
    this.ticks += 1
    for (const { id: battleId } of await listLockedBattleIds(this.db)) {
      if (await beginBattle(this.db, battleId)) {
        await publishBattleChanged(
          this.redis,
          this.db,
          this.config,
          this.logger,
          battleId,
        )
      }
    }

    for (const { id: battleId } of await listRunningBattleIds(this.db)) {
      const reveals = await revealDueRounds(this.db, battleId)
      if (reveals.length > 0) {
        await publishBattleChanged(
          this.redis,
          this.db,
          this.config,
          this.logger,
          battleId,
        )
      }
      const battle = await getBattleRecord(this.db, battleId)
      if (canSettleBattle(battle)) {
        const settled = await settleBattle(this.db, this.config, battleId)
        if (settled) {
          await publishBattleChanged(
            this.redis,
            this.db,
            this.config,
            this.logger,
            battleId,
          )
        }
        continue
      }
    }

    for (const { id: battleId } of await listExpiredWaitingBattleIds(this.db)) {
      if (await expireBattle(this.db, battleId)) {
        await publishBattleChanged(
          this.redis,
          this.db,
          this.config,
          this.logger,
          battleId,
        )
      }
    }

    if (this.ticks % 40 === 0) {
      const seeded = await seedLobbyRooms(this.db)
      if (seeded > 0) {
        await publishBattleLobbyChanged(this.redis, this.logger)
      }
    }
  }
}
