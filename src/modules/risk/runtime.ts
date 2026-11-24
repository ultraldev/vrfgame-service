import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import { BackgroundJobs } from '@/lib/jobs'
import { redisLeaderLock } from '@/lib/leader'

import { takeExposureSnapshot } from './exposure'

const EXPOSURE_INTERVAL_MS = 5 * 60 * 1000

export class RiskRuntime {
  private readonly jobs: BackgroundJobs

  constructor(db: Db, redis: Redis, logger: FastifyBaseLogger) {
    this.jobs = new BackgroundJobs(redisLeaderLock(redis), logger, [
      {
        intervalMs: EXPOSURE_INTERVAL_MS,
        leaderKey: 'risk:exposure:leader',
        name: 'risk:exposure-snapshot',
        run: async () => {
          await takeExposureSnapshot(db)
        },
      },
    ])
  }

  start() {
    return this.jobs.start()
  }

  stop() {
    return this.jobs.stop()
  }

  getStatuses() {
    return this.jobs.getStatuses()
  }
}
