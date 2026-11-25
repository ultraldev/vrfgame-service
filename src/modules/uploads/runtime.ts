import type { FastifyBaseLogger } from 'fastify'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import { BackgroundJobs } from '@/lib/jobs'
import { redisLeaderLock } from '@/lib/leader'
import type { Storage } from '@/plugins/storage'

import { cleanupExpiredUploads } from './service'

const CLEANUP_INTERVAL_MS = 15 * 60 * 1000

export class UploadRuntime {
  private readonly jobs: BackgroundJobs
  private readonly logger: FastifyBaseLogger

  constructor(
    db: Db,
    redis: Redis,
    storage: Storage,
    logger: FastifyBaseLogger,
  ) {
    this.logger = logger
    this.jobs = new BackgroundJobs(redisLeaderLock(redis), logger, [
      {
        intervalMs: CLEANUP_INTERVAL_MS,
        leaderKey: 'uploads:cleanup:leader',
        name: 'uploads:cleanup',
        run: async (signal) => {
          if (signal.aborted) {
            return
          }
          const result = await cleanupExpiredUploads(db, storage, logger)
          if (result.deleted > 0 || result.failed > 0) {
            this.logger.info(result, 'Upload cleanup completed')
          }
        },
      },
    ])
  }

  async start() {
    await this.jobs.start()
    this.logger.info(
      { instanceId: this.jobs.instanceId },
      'Upload runtime ready',
    )
  }

  async stop() {
    await this.jobs.stop()
  }

  getStatuses() {
    return this.jobs.getStatuses()
  }
}
