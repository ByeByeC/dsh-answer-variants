import type { AnswerStyleRepository } from '../storage/answer-styles.ts'
import { errorResponse, type RouteDefinition } from './routes.ts'
import { DomainError } from '../domain/model.ts'

export function createStyleRoutes(repository: AnswerStyleRepository): RouteDefinition[] {
  return ['styles', 'styles/update'].map((suffix) => ({
    path: `/api/answer-variants/${suffix}`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      try {
        const body: unknown = suffix === 'styles' ? {} : await request.json()
        const settings = suffix === 'styles'
          ? await repository.read()
          : await repository.update(body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {})
        return new Response(JSON.stringify({ ok: true, settings }), {
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        })
      } catch (error) {
        if (error instanceof SyntaxError) return errorResponse(new DomainError('INVALID_STATE', '风格配置请求格式不正确'))
        if (error instanceof DomainError && error.code === 'CONFLICT') {
          return errorResponse(new DomainError('CONFLICT', '回答风格正在其它页面保存，请稍后重试'))
        }
        return errorResponse(error)
      }
    },
  }))
}
