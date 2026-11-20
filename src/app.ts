import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod'
import Fastify from 'fastify'
import type { FastifyServerOptions } from 'fastify'

import { loadConfig } from '@/lib/config'
import type { AppConfig } from '@/lib/config'
import { createFastifyOptions } from '@/lib/fastify'
import { registerPlugins } from '@/plugins'
import { registerRealtime } from '@/realtime'
import { registerRoutes } from '@/routes'

export interface BuildAppOptions {
  config?: AppConfig
  fastify?: FastifyServerOptions
}

export async function buildApp(input: BuildAppOptions = {}) {
  const settings = input.config ?? loadConfig()
  const app = Fastify(createFastifyOptions(settings, input.fastify))
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)

  await registerPlugins(app, settings)
  await registerRoutes(app)

  // Socket.IO and the realtime handlers belong to the application lifecycle:
  // starting them here means a failure during startup closes the app instead of
  // leaving an HTTP server without its realtime transport.
  app.addHook('onReady', async () => {
    await app.attachSocket()
    registerRealtime(app)
  })

  return app
}

export default buildApp
