import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import { BackgroundJobs } from '@/lib/jobs'
import { redisLeaderLock } from '@/lib/leader'

import { syncRecentDeposits } from './service'

const TICK_MS = 2 * 60 * 1000

export class PromotionRuntime {
  private readonly db: Db
  private readonly jobs: BackgroundJobs
  private readonly logger: FastifyBaseLogger
  private readonly redis: Pick<Redis, 'publish'>

  constructor(db: Db, redis: Redis, logger: FastifyBaseLogger) {
    this.db = db
    this.logger = logger
    this.redis = redis
    this.jobs = new BackgroundJobs(redisLeaderLock(redis), logger, [
      {
        intervalMs: TICK_MS,
        leaderKey: 'promotions:deposit-sync:leader',
        name: 'promotions:deposit-sync',
        run: () => this.tick(),
      },
    ])
  }

  async start() {
    await this.jobs.start()
    this.logger.info(
      { instanceId: this.jobs.instanceId },
      'Promotion runtime ready',
    )
  }

  async stop() {
    await this.jobs.stop()
  }

  getStatuses() {
    return this.jobs.getStatuses()
  }

  private async tick() {
    const result = await syncRecentDeposits(this.db, this.redis)
    if (result.granted > 0) {
      this.logger.info(result, 'Promotion deposit bonuses granted')
    }
  }
}
