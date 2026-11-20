import type { FastifyInstance } from 'fastify'

import { buildApp } from '@/app'
import { loadConfig } from '@/lib/config'

async function start() {
  const config = loadConfig()
  const app = await buildApp({ config })
  let shuttingDown = false

  async function shutdown(
    application: FastifyInstance,
    signal: NodeJS.Signals,
  ) {
    if (shuttingDown) {
      return
    }

    shuttingDown = true
    application.log.info({ signal }, `shutting down (${signal})`)
    try {
      await application.close()
    } catch (error) {
      application.log.error({ err: error }, 'Graceful shutdown failed')
      process.exitCode = 1
    }
  }

  function onSignal(signal: NodeJS.Signals) {
    void shutdown(app, signal)
  }

  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    await app.listen({ host: config.HOST, port: config.PORT })
  } catch (error) {
    // Startup can fail after plugins opened resources (database pool, Redis,
    // Socket.IO); close them before exiting so the process does not hang.
    app.log.error({ err: error }, 'Failed to start the server')
    await shutdown(app, 'SIGTERM')
    process.exitCode = 1
  }
}

await start()
