import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import { API_PREFIX } from '@/lib/api'
import { badRequest } from '@/lib/domain-errors'
import { webhookFailures } from '@/lib/schemas'

import cryptoRoutes from './crypto/routes'
import fiatRoutes from './fiat/routes'
import { captureRawBody, requestHeaders } from './http'

const WebhookParams = z.object({
  providerCode: z.string().trim().min(1).max(64),
})

const WebhookResult = z.object({
  duplicate: z.boolean(),
  ignored: z.boolean(),
  processed: z.number().int(),
})

z.globalRegistry.add(WebhookResult, { id: 'PaymentWebhookResult' })

const failures = webhookFailures

/**
 * Webhook entry point shared by every rail and every provider.
 *
 * Each provider used to own a dedicated route plus a dedicated service method
 * (`/webhooks/kucoin` and `/webhooks/zeffra`), so onboarding a provider meant
 * touching the router, the webhook service, and its dispatch switch. One route
 * keyed by provider code keeps that cost at a registry entry.
 */
function providerWebhooks(fastify: FastifyInstance, _options: unknown) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()

  app.route({
    // Provider retries are legitimate bursts; signature verification is what
    // gates them, so the global rate limit must not drop confirmations.
    config: { rateLimit: false },
    handler: async (request, reply) => {
      const rawBody = request.rawBody
      if (!rawBody || rawBody.length === 0) {
        throw badRequest('Missing raw body')
      }
      return reply
        .code(200)
        .send(
          await fastify.paymentWebhook.handle(
            request.params.providerCode,
            rawBody,
            requestHeaders(request),
          ),
        )
    },
    method: 'POST',
    preParsing: captureRawBody,
    schema: {
      hide: true,
      params: WebhookParams,
      response: { 200: WebhookResult, ...failures },
    },
    url: `${API_PREFIX}/webhooks/:providerCode`,
  })
}

export async function registerPaymentRoutes(app: FastifyInstance) {
  await app.register(cryptoRoutes)
  await app.register(fiatRoutes)
  await app.register(providerWebhooks)
}
