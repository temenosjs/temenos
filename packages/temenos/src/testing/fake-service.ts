import type { AnyElysia } from 'elysia'
import { TemenosConfigError } from '../errors/config-error'
import type { ServiceClient } from '../services/index'
import { localServices } from '../services/local'
import { assertServiceName } from '../services/names'

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options'

/** One call a fake service received. */
export interface FakeCall {
  /** `GET`, `POST`, ... */
  readonly method: string
  /** The path called, such as `/books/b1`. */
  readonly path: string
  /** The query string, as an object. */
  readonly query: Record<string, string>
  /** The JSON body, or `undefined` for a call without one. */
  readonly body: unknown
  /** The headers it came with (the service token included). */
  readonly headers: Headers
}

/** The answer of one route of a fake service, set by the test. */
export interface FakeRoute<Data> {
  /**
   * Answers with `data` (as JSON, status 200 unless `status` is given). A function is called with
   * each call and its answer is sent.
   */
  returns(
    data: Data | ((call: FakeCall) => Data | Promise<Data>),
    options?: { status?: number },
  ): void
  /**
   * Answers with an error in the standard error body: `fails(404, { code: 'NOT_FOUND' })`.
   */
  fails(status: number, body?: { code?: string; message?: string; [field: string]: unknown }): void
  /** The calls this route received, oldest first. */
  readonly calls: readonly FakeCall[]
}

type DataOf<F> = F extends (...args: never[]) => Promise<infer Answer>
  ? Answer extends { data: infer Data }
    ? NonNullable<Data>
    : unknown
  : unknown

/**
 * The fake of a service client: the same paths, each method a `FakeRoute`. A path parameter given
 * a value (`books({ id: 'b1' })`) matches that value; given nothing (`books()`), any value.
 */
export type FakeOf<T> = (T extends (...args: infer Args) => infer Next
  ? Next extends Promise<unknown>
    ? unknown
    : (...args: Partial<Args>) => FakeOf<Next>
  : unknown) & {
  readonly [Key in keyof T]: Key extends Method ? FakeRoute<DataOf<T[Key]>> : FakeOf<T[Key]>
}

/** What `fakeService()` returns. */
export type FakeService<App extends AnyElysia> = FakeOf<ServiceClient<App>> & {
  /** Every call the fake received, oldest first, set or not. */
  readonly calls: readonly FakeCall[]
  /** Forgets every answer and call. */
  reset(): void
  /** Takes the fake away: the service's clients call the real address again. */
  restore(): void
}

interface Answer {
  readonly method: string
  /** Path segments; `null` matches any one segment. */
  readonly segments: ReadonlyArray<string | null>
  respond: ((call: FakeCall) => Promise<Response>) | undefined
  readonly calls: FakeCall[]
}

const METHODS = new Set<string>(['get', 'post', 'put', 'patch', 'delete', 'head', 'options'])

const matches = (answer: Answer, method: string, parts: readonly string[]) =>
  answer.method === method &&
  answer.segments.length === parts.length &&
  answer.segments.every((segment, i) => segment === null || segment === parts[i])

/**
 * A fake of another service of the system, for tests of one service: every `service('<name>')`
 * client in this process calls it instead of the network, still through the client's timeout,
 * retries and circuit breaker. Typed by that service's `App`: set each route's answer with
 * `returns` or `fails`, read the calls it got with `calls`. A call to a route with no answer gets
 * `501 FAKE_NOT_SET`. Call `restore()` when the test ends.
 *
 * @example
 * import { fakeService, testApp } from 'temenos/testing'
 * import type { App as CatalogApp } from '@library/catalog'
 *
 * const catalog = fakeService<CatalogApp>('catalog')
 * catalog.books({ id: 'b1' }).get.returns({ id: 'b1', title: 'Dune', available: true })
 * catalog.books().get.fails(404, { code: 'NOT_FOUND' })
 *
 * const t = testApp(loansApp)
 * await t.as('member-1').loans.post({ bookId: 'b1' })
 * expect(catalog.books({ id: 'b1' }).get.calls).toHaveLength(1)
 * catalog.restore()
 */
export function fakeService<const App extends AnyElysia>(name: string): FakeService<App> {
  assertServiceName(name, 'fakeService()')
  if (localServices.has(name)) {
    throw new TemenosConfigError(
      `fakeService('${name}'): a '${name}' service already runs in this process (a testSystem or another fake). Restore it first.`,
    )
  }
  const answers: Answer[] = []
  const calls: FakeCall[] = []

  const answerOf = (method: string, segments: ReadonlyArray<string | null>): Answer => {
    const key = segments.map((s) => s ?? '*').join('/')
    let found = answers.find(
      (a) => a.method === method && a.segments.map((s) => s ?? '*').join('/') === key,
    )
    if (!found) {
      found = { method, segments, respond: undefined, calls: [] }
      // exact paths are tried before ones with any-value segments
      const exact = !segments.includes(null)
      if (exact) answers.unshift(found)
      else answers.push(found)
    }
    return found
  }

  const route = (method: string, segments: ReadonlyArray<string | null>): FakeRoute<unknown> => ({
    returns(data, options = {}) {
      const status = options.status ?? 200
      answerOf(method, segments).respond = async (call) => {
        const value =
          typeof data === 'function' ? await (data as (c: FakeCall) => unknown)(call) : data
        return value === undefined || value === null
          ? new Response(null, { status: status === 200 ? 204 : status })
          : Response.json(value, { status })
      }
    },
    fails(status, body = {}) {
      if (!Number.isInteger(status) || status < 400 || status > 599) {
        throw new TemenosConfigError(
          `fakeService('${name}') fails(${status}): an error status from 400 to 599.`,
        )
      }
      answerOf(method, segments).respond = async () =>
        Response.json(
          {
            statusCode: status,
            error: 'Error',
            message: body.message ?? `fake '${name}' answered ${status}`,
            code: body.code ?? 'FAKE_ERROR',
            requestId: '',
            ...body,
          },
          { status },
        )
    },
    get calls() {
      return answerOf(method, segments).calls
    },
  })

  const pathProxy = (segments: ReadonlyArray<string | null>): unknown =>
    new Proxy(() => undefined, {
      get(_, key) {
        if (typeof key !== 'string') return undefined
        if (segments.length === 0 && key === 'calls') return calls
        if (segments.length === 0 && key === 'reset') return reset
        if (segments.length === 0 && key === 'restore') return restore
        if (METHODS.has(key)) return route(key.toUpperCase(), segments)
        if (key === 'index') return pathProxy(segments)
        return pathProxy([...segments, key])
      },
      apply(_, __, args: unknown[]) {
        const params = args[0]
        if (params === undefined || params === null) return pathProxy([...segments, null])
        const value =
          typeof params === 'object' ? Object.values(params as Record<string, unknown>)[0] : params
        return pathProxy([...segments, String(value)])
      },
    })

  const reset = () => {
    answers.length = 0
    calls.length = 0
  }
  const local = {
    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
      const text = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text()
      let body: unknown
      if (text) {
        try {
          body = JSON.parse(text)
        } catch {
          body = text
        }
      }
      const call: FakeCall = {
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body,
        headers: request.headers,
      }
      calls.push(call)
      const answer = answers.find((a) => a.respond && matches(a, request.method, parts))
      if (!answer?.respond) {
        return Response.json(
          {
            statusCode: 501,
            error: 'Not Implemented',
            message: `fake '${name}' has no answer for ${request.method} ${url.pathname}. Set one with .returns() or .fails().`,
            code: 'FAKE_NOT_SET',
            requestId: '',
          },
          { status: 501 },
        )
      }
      answer.calls.push(call)
      return answer.respond(call)
    },
  }
  const restore = () => {
    if (localServices.get(name) === local) localServices.delete(name)
  }
  localServices.set(name, local)
  return pathProxy([]) as FakeService<App>
}
