/**
 * HTTP route table for the browser half.
 *
 * Registered on the shared /api channel through the connection service
 * (ctx.connection.fetch.register), so trust checks and browser-session
 * authentication happen before these handlers run. Every response is JSON and
 * errors carry a stable code the client can branch on.
 */
import { DomainError } from '../domain/model.ts'
import { AdapterError } from '../host/dsh-adapter.ts'
import type { AnswerVariantsService } from '../application/service.ts'

export interface RouteRequest {
  json(): Promise<unknown>
}

export interface RouteDefinition {
  path: string
  methods: string[]
  requestBody: 'buffered'
  fetch(request: RouteRequest): Promise<Response>
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function fail(code: string, message: string, status: number): Response {
  return json({ ok: false, code, message }, status)
}

const DOMAIN_STATUS: Record<string, number> = {
  NOT_FOUND: 404,
  CONFLICT: 409,
  OPERATION_CONFLICT: 409,
  REVISION_MISMATCH: 409,
  STALE_HEAD: 409,
  VARIANT_NOT_READY: 409,
  VARIANT_RUNNING: 409,
  HAS_CONTINUATION: 409,
  RUN_NOT_TERMINAL: 409,
  INVALID_STATE: 409,
  RECOVERY_REQUIRED: 409,
}

const ADAPTER_STATUS: Record<string, number> = {
  NO_SERVICE: 503,
  NOT_LIVE: 409,
  NOT_MATERIALIZED: 409,
  NO_COMPLETED_TURN: 409,
  UNSUPPORTED_INPUT: 422,
  NO_MODEL: 409,
  RUN_NOT_FOUND: 404,
  NOT_COMPLETED: 409,
}

export function errorResponse(error: unknown): Response {
  if (error instanceof DomainError) return fail(error.code, error.message, DOMAIN_STATUS[error.code] ?? 400)
  if (error instanceof AdapterError) return fail(error.code, error.message, ADAPTER_STATUS[error.code] ?? 400)
  const message = error instanceof Error ? error.message : String(error)
  return fail('INTERNAL', message, 500)
}

function field(body: unknown, name: string): unknown {
  return body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined
}

async function readBody(request: RouteRequest): Promise<Record<string, unknown>> {
  try {
    const body = await request.json()
    return body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function requireString(body: Record<string, unknown>, name: string): string {
  const value = body[name]
  if (typeof value !== 'string' || value === '') throw new DomainError('INVALID_STATE', `"${name}" must be a non-empty string`)
  return value
}

function optionalNumber(body: Record<string, unknown>, name: string): number | undefined {
  const value = body[name]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

export function createRoutes(service: AnswerVariantsService): RouteDefinition[] {
  const wrap = (handler: (body: Record<string, unknown>) => Promise<unknown>): RouteDefinition['fetch'] => {
    return async (request) => {
      try {
        const body = await readBody(request)
        return json({ ok: true, ...(await handler(body) as Record<string, unknown>) })
      } catch (error) {
        return errorResponse(error)
      }
    }
  }

  return [
    {
      path: '/api/answer-variants/capabilities',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async () => ({ capabilities: await service.capabilities() })),
    },
    {
      path: '/api/answer-variants/adopt',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => ({
        view: await service.adopt({
          conversationId: requireString(body, 'conversationId'),
          sessionId: requireString(body, 'sessionId'),
          turnId: requireString(body, 'turnId'),
        }),
      })),
    },
    {
      path: '/api/answer-variants/resolve',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => {
        const view = await service.resolve(requireString(body, 'sessionId'))
        return view === null ? { found: false } : { found: true, view }
      }),
    },
    {
      path: '/api/answer-variants/rewrite/visible',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => ({
        accepted: service.displayed(requireString(body, 'conversationId'), requireString(body, 'runId'), requireString(body, 'sessionId')),
      })),
    },
    {
      path: '/api/answer-variants/rewrite/left',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async body => {
        service.leaveRevision(requireString(body, 'runId'), requireString(body, 'sessionId'))
        return {}
      }),
    },
    ...(['retry', 'rewrite'] as const).map((kind): RouteDefinition => ({
      path: `/api/answer-variants/${kind}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => {
        const guide = field(body, 'guide')
        const expectedRevision = optionalNumber(body, 'expectedRevision')
        if (expectedRevision === undefined) throw new DomainError('INVALID_STATE', '"expectedRevision" is required')
        const result = await service[kind]({
          streamRewrite: kind === 'rewrite' && body.streamRewrite === true,
          conversationId: requireString(body, 'conversationId'),
          sessionId: requireString(body, 'sessionId'),
          turnId: requireString(body, 'turnId'),
          operationId: requireString(body, 'operationId'),
          payloadHash: requireString(body, 'payloadHash'),
          guide: guide !== null && typeof guide === 'object' && typeof (guide as Record<string, unknown>).instruction === 'string'
            ? {
                ...(typeof field(guide, 'presetName') === 'string' ? { presetName: String(field(guide, 'presetName')).trim().slice(0, 60) } : {}),
                presetId: typeof (guide as Record<string, unknown>).presetId === 'string' ? (guide as Record<string, unknown>).presetId as string : null,
                presetVersion: typeof (guide as Record<string, unknown>).presetVersion === 'number' ? (guide as Record<string, unknown>).presetVersion as number : null,
                instruction: (guide as Record<string, unknown>).instruction as string,
              }
            : null,
          expectedRevision,
          expectedHeadRef: field(body, 'expectedHeadRef') as never,
        })
        return {
          runId: result.runId,
          state: result.state,
          variantId: result.variantId,
          branchId: result.branchId,
          activated: result.activated,
          deduplicated: result.deduplicated,
          view: result.view,
        }
      }),
    })),
    {
      path: '/api/answer-variants/select',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => {
        const expectedRevision = optionalNumber(body, 'expectedRevision')
        if (expectedRevision === undefined) throw new DomainError('INVALID_STATE', '"expectedRevision" is required')
        return {
          view: await service.select({
            conversationId: requireString(body, 'conversationId'),
            variantId: requireString(body, 'variantId'),
            expectedRevision,
            expectedHeadRef: field(body, 'expectedHeadRef') as never,
            targetHasContinuation: field(body, 'targetHasContinuation') === true,
          }),
        }
      }),
    },
    {
      path: '/api/answer-variants/branch',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => {
        const expectedRevision = optionalNumber(body, 'expectedRevision')
        if (expectedRevision === undefined) throw new DomainError('INVALID_STATE', '"expectedRevision" is required')
        return {
          view: await service.branch({
            conversationId: requireString(body, 'conversationId'),
            variantId: requireString(body, 'variantId'),
            expectedRevision,
          }),
        }
      }),
    },
    {
      path: '/api/answer-variants/cancel',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => ({
        view: await service.cancel({
          conversationId: requireString(body, 'conversationId'),
          runId: requireString(body, 'runId'),
        }),
      })),
    },
    {
      path: '/api/answer-variants/status',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => ({
        run: await service.status({
          conversationId: requireString(body, 'conversationId'),
          runId: requireString(body, 'runId'),
        }),
      })),
    },
    {
      path: '/api/answer-variants/view',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: wrap(async (body) => ({
        view: await service.view(requireString(body, 'conversationId')),
      })),
    },
  ]
}
