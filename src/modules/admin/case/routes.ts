import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import type { FastifyInstance } from 'fastify'
import * as z from 'zod'

import { API_PREFIX } from '@/lib/api'
import { resourceFailures } from '@/lib/schemas'

import {
  AdminCase,
  AdminCaseList,
  AdminCaseParams,
  AdminCasePriceParams,
  AdminCasePriceUpdate,
  AdminCaseRevisionList,
  AdminCasesQuery,
  AdminCratePrice,
  AdminCreateCaseRequest,
  AdminCreateCaseRevision,
  AdminUpdateCase,
} from './schema'
import {
  caseDetail,
  cloneCase,
  createCase,
  createRevision,
  deleteCase,
  deletePrice,
  listCases,
  listRevisions,
  updateCase,
  upsertPrice,
} from './service'

const PREFIX = `${API_PREFIX}/admin/cases`
const failures = resourceFailures

export function registerAdminCaseRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>()
  const adminOnly = fastify.auth.roles(['admin'])

  app.route({
    handler: (request) => listCases(fastify.db, request.query),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCases',
      querystring: AdminCasesQuery,
      response: { 200: AdminCaseList, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: async (request, reply) => {
      const created =
        'sourceCaseId' in request.body
          ? await cloneCase(fastify.db, request.body.sourceCaseId)
          : await createCase(fastify.db, fastify.storage, request.body)
      return reply.code(201).send(created)
    },
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateCaseRequest,
      operationId: 'adminCreateCase',
      response: { 201: AdminCase, ...failures },
    },
    url: PREFIX,
  })

  app.route({
    handler: (request) => caseDetail(fastify.db, request.params.caseId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCase',
      params: AdminCaseParams,
      response: { 200: AdminCase, ...failures },
    },
    url: `${PREFIX}/:caseId`,
  })

  app.route({
    handler: (request) =>
      updateCase(
        fastify.db,
        fastify.storage,
        request.params.caseId,
        request.body,
      ),
    method: 'PATCH',
    preHandler: adminOnly,
    schema: {
      body: AdminUpdateCase,
      operationId: 'adminUpdateCase',
      params: AdminCaseParams,
      response: { 200: AdminCase, ...failures },
    },
    url: `${PREFIX}/:caseId`,
  })

  app.route({
    handler: async (request, reply) => {
      await deleteCase(fastify.db, request.params.caseId)
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteCase',
      params: AdminCaseParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/:caseId`,
  })

  app.route({
    handler: (request) => listRevisions(fastify.db, request.params.caseId),
    method: 'GET',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminGetCaseRevisions',
      params: AdminCaseParams,
      response: { 200: AdminCaseRevisionList, ...failures },
    },
    url: `${PREFIX}/:caseId/revisions`,
  })

  app.route({
    handler: async (request, reply) =>
      reply
        .code(201)
        .send(
          await createRevision(
            fastify.db,
            fastify.storage,
            request.params.caseId,
            request.body,
          ),
        ),
    method: 'POST',
    preHandler: adminOnly,
    schema: {
      body: AdminCreateCaseRevision,
      operationId: 'adminCreateCaseRevision',
      params: AdminCaseParams,
      response: { 201: AdminCase, ...failures },
    },
    url: `${PREFIX}/:caseId/revisions`,
  })

  app.route({
    handler: (request) =>
      upsertPrice(
        fastify.db,
        request.params.caseId,
        request.params.currencyCode,
        request.body.price,
      ),
    method: 'PUT',
    preHandler: adminOnly,
    schema: {
      body: AdminCasePriceUpdate,
      operationId: 'adminSetCasePrice',
      params: AdminCasePriceParams,
      response: { 200: AdminCratePrice, ...failures },
    },
    url: `${PREFIX}/:caseId/prices/:currencyCode`,
  })

  app.route({
    handler: async (request, reply) => {
      await deletePrice(
        fastify.db,
        request.params.caseId,
        request.params.currencyCode,
      )
      return reply.code(204).send()
    },
    method: 'DELETE',
    preHandler: adminOnly,
    schema: {
      operationId: 'adminDeleteCasePrice',
      params: AdminCasePriceParams,
      response: { 204: z.void(), ...failures },
    },
    url: `${PREFIX}/:caseId/prices/:currencyCode`,
  })
}
