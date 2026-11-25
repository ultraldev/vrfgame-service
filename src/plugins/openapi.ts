import swagger from '@fastify/swagger'
import type { SwaggerTransform } from '@fastify/swagger'
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
} from '@fastify/type-provider-zod'
import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'

function uploadTransform(document: Parameters<SwaggerTransform>[0]) {
  const transformed = jsonSchemaTransform(document)
  if (document.schema?.operationId !== 'createUpload') {
    return transformed
  }
  return {
    ...transformed,
    schema: {
      ...transformed.schema,
      body: {
        additionalProperties: false,
        properties: {
          file: {
            description:
              'Image file. Maximum size is 5 MiB. The server validates bytes and converts the image to WebP.',
            format: 'binary',
            type: 'string',
          },
        },
        required: ['file'],
        type: 'object',
      },
    },
  }
}

function openapi(fastify: FastifyInstance, _options: unknown) {
  fastify.register(swagger, {
    openapi: {
      info: {
        description: 'VRF Game API contract',
        title: 'VRF Game Service',
        version: '1.0.0',
      },
    },
    transform: uploadTransform,
    transformObject: jsonSchemaTransformObject,
  })
}

export default fp(openapi, { name: 'openapi' })
