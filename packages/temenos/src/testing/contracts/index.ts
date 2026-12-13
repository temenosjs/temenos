/**
 * Shared test suites for providers (DESIGN §20). A provider's own test file calls one function per
 * contract it implements, so every provider is held to the same behaviour:
 *
 * ```ts
 * import { cacheContract } from 'temenos/testing/contracts'
 *
 * cacheContract('redis', async () => {
 *   const { provider, stop } = await startProvider(redis({ url }), Cache)
 *   return { provider, stop }
 * })
 * ```
 *
 * Imports `bun:test`, so it is for test files only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import type { AnyElysia } from 'elysia'
import { createApp } from '../../app'
import { runWithContext } from '../../context'
import { shutdown } from '../../elysia/shutdown'
import type {
  CacheProvider,
  Contract,
  ErrorTrackerProvider,
  ImplementationOf,
  MailProvider,
  QueueProvider,
  SearchProvider,
  SearchRequest,
  SmsProvider,
  StorageProvider,
} from '../../plugins/contracts'
import { provider as providerOfApp } from '../../plugins/provider'
import { registryOf } from '../../plugins/registry'

/** What a provider's test hands to a suite: the provider, and how to stop it afterwards. */
export interface ContractHarness<Provider> {
  readonly provider: Provider
  stop?(): Promise<void> | void
}

/** Builds the provider under test. Called once per suite. */
export type ContractSetup<Provider> = () =>
  | Promise<ContractHarness<Provider>>
  | ContractHarness<Provider>

/** Extra hooks for a suite that sends something out. */
export interface SendHarness<Provider> extends ContractHarness<Provider> {
  /** Makes the next `send` fail the way a provider's own outage would (a 500 from its API). */
  failNext?(): Promise<void> | void
}

/**
 * Starts a plugin inside a real app and returns the provider it registered for `contract`, with a
 * `stop` that shuts the app down. For providers that are only reachable through an app.
 */
export async function startProvider<const C extends Contract>(
  plugin: AnyElysia,
  contract: C,
): Promise<{ provider: ImplementationOf<C>; stop(): Promise<void> }> {
  let found: ImplementationOf<C> | undefined
  const app = (createApp({ logger: { level: 'silent' } }) as unknown as AnyElysia)
    .use(plugin)
    .get('/__provider', () => {
      found = providerOfApp(contract)
      return 'ok'
    })
  // the first request starts the plugins; the handler then reads the provider from the request's app
  const response = await app.handle(new Request('http://localhost/__provider'))
  if (!found) {
    throw new Error(
      `startProvider: the plugin did not provide ${contract.name} (answered ${response.status}: ${await response.text()}).`,
    )
  }
  const registry = registryOf(app)
  return {
    provider: found,
    stop: async () => {
      if (registry)
        await runWithContext({ requestId: 'contract-stop' }, () => shutdown(app as never, registry))
    },
  }
}

function suite<Provider, Harness extends ContractHarness<Provider>>(
  contract: string,
  name: string,
  setup: () => Promise<Harness> | Harness,
  tests: (harness: () => Harness) => void,
) {
  describe(`${contract} contract: ${name}`, () => {
    let harness: Harness | undefined
    beforeAll(async () => {
      harness = await setup()
    })
    afterAll(async () => {
      await harness?.stop?.()
    })
    tests(() => {
      if (!harness) throw new Error(`${contract} contract: setup did not finish`)
      return harness
    })
  })
}

const unique = (prefix: string) => `${prefix}-${crypto.randomUUID()}`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Polls `check` until it is true or `ms` pass, running `between` (a fake's way to run work) each time. */
async function until(check: () => boolean, ms: number, between?: () => Promise<void> | void) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    await between?.()
    if (check()) return true
    await sleep(50)
  }
  await between?.()
  return check()
}

/** Cache: JSON values, expiry, deletion and (when offered) atomic counters. */
export function cacheContract(name: string, setup: ContractSetup<CacheProvider>) {
  suite('Cache', name, setup, (h) => {
    it('answers undefined for a key that was never set', async () => {
      expect(await h().provider.get(unique('missing'))).toBeUndefined()
    })

    it('stores and returns JSON values', async () => {
      const { provider } = h()
      const values: unknown[] = [
        { title: 'Dune', copies: [1, 2], nested: { ok: true } },
        [1, 'a'],
        42,
        'text',
        true,
      ]
      for (const value of values) {
        const key = unique('json')
        await provider.set(key, value)
        expect(await provider.get(key)).toEqual(value)
      }
    })

    it('replaces the value of an existing key', async () => {
      const { provider } = h()
      const key = unique('replace')
      await provider.set(key, 'one')
      await provider.set(key, 'two')
      expect(await provider.get(key)).toBe('two')
    })

    it('deletes a key, and deleting a missing key is not an error', async () => {
      const { provider } = h()
      const key = unique('delete')
      await provider.set(key, 1)
      await provider.delete(key)
      expect(await provider.get(key)).toBeUndefined()
      await provider.delete(key)
    })

    it('forgets a value after its ttl (seconds)', async () => {
      const { provider } = h()
      const key = unique('ttl')
      await provider.set(key, 'soon gone', { ttl: 0.3 })
      expect(await provider.get(key)).toBe('soon gone')
      await sleep(600)
      expect(await provider.get(key)).toBeUndefined()
    })

    it('keeps a value with no ttl', async () => {
      const { provider } = h()
      const key = unique('forever')
      await provider.set(key, 'kept')
      await sleep(100)
      expect(await provider.get(key)).toBe('kept')
    })

    it('counts atomically with increment, one counter per key', async () => {
      const { provider } = h()
      if (!provider.increment) return // optional method
      const key = unique('count')
      const counts = await Promise.all(
        Array.from({ length: 10 }, () => provider.increment?.(key, { ttl: 30 })),
      )
      expect([...counts].sort((a, b) => Number(a) - Number(b))).toEqual(
        Array.from({ length: 10 }, (_, i) => i + 1),
      )
      expect(await provider.increment(unique('other'), { ttl: 30 })).toBe(1)
    })

    it('sets the counter lifetime on the first increment only', async () => {
      const { provider } = h()
      if (!provider.increment) return
      const key = unique('window')
      // 3 s, not 1: a store with a one-second clock (Memcached) may end a window up to a second early
      expect(await provider.increment(key, { ttl: 3 })).toBe(1)
      await sleep(1000)
      expect(await provider.increment(key, { ttl: 60 })).toBe(2) // does not extend the first lifetime
      await sleep(2200)
      expect(await provider.increment(key, { ttl: 60 })).toBe(1) // the first window is over
    })
  })
}

const BOOKS = [
  { id: 'b1', title: 'Dune', author: 'Frank Herbert', genre: 'scifi', year: 1965, available: true },
  {
    id: 'b2',
    title: 'Emma',
    author: 'Jane Austen',
    genre: 'classic',
    year: 1815,
    available: false,
  },
  {
    id: 'b3',
    title: 'Neuromancer',
    author: 'William Gibson',
    genre: 'scifi',
    year: 1984,
    available: true,
  },
  {
    id: 'b4',
    title: 'Persuasion',
    author: 'Jane Austen',
    genre: 'classic',
    year: 1817,
    available: true,
  },
  {
    id: 'b5',
    title: 'Foundation',
    author: 'Isaac Asimov',
    genre: 'scifi',
    year: 1951,
    available: false,
  },
]

/** Search: documents go in, and come out by words, filters, sort, pages and facet counts. */
export function searchContract(name: string, setup: ContractSetup<SearchProvider>) {
  suite('Search', name, setup, (h) => {
    const index = {
      name: `books-${crypto.randomUUID().slice(0, 8)}`,
      fields: {
        title: 'text',
        author: 'text',
        genre: 'keyword',
        year: 'number',
        available: 'boolean',
      },
      sortable: ['year', 'title'],
    } as const
    const ask = (request: Partial<SearchRequest> = {}) =>
      h().provider.query(index as never, {
        q: '',
        filter: {},
        page: 1,
        limit: 20,
        facets: [],
        ...request,
      })
    const ids = (r: { hits: { id: string }[] }) => r.hits.map((x) => x.id).sort()

    it('creates the index again without harm, and an empty index has no hits', async () => {
      await h().provider.ensureIndex(index as never)
      await h().provider.ensureIndex(index as never)
      expect(await ask()).toMatchObject({ hits: [], total: 0 })
    })

    it('stores documents and gives them back whole, extra fields included', async () => {
      await h().provider.upsert(
        index as never,
        [
          ...BOOKS.map((b) => ({ ...b })),
          { ...BOOKS[0], id: 'b6', title: 'Dune Messiah', note: 'sequel' },
        ] as never,
      )
      const all = await ask()
      expect(all.total).toBe(6)
      expect(all.hits.find((x) => x.id === 'b6')).toMatchObject({
        title: 'Dune Messiah',
        note: 'sequel',
        year: 1965,
        available: true,
      })
    })

    it('finds by words in any text field, ignoring case', async () => {
      expect(ids(await ask({ q: 'austen' }))).toEqual(['b2', 'b4'])
      expect(ids(await ask({ q: 'NEUROMANCER' }))).toEqual(['b3'])
      expect((await ask({ q: 'zzzzqqq' })).total).toBe(0)
    })

    it('filters by exact value, list, boolean and range, and all together', async () => {
      expect(ids(await ask({ filter: { genre: 'classic' } }))).toEqual(['b2', 'b4'])
      expect(ids(await ask({ filter: { genre: ['classic', 'scifi'] } }))).toHaveLength(6)
      expect(ids(await ask({ filter: { available: false } }))).toEqual(['b2', 'b5'])
      expect(ids(await ask({ filter: { year: { gte: 1900, lte: 1970 } } }))).toEqual([
        'b1',
        'b5',
        'b6',
      ])
      expect(ids(await ask({ filter: { year: { gt: 1965 } } }))).toEqual(['b3'])
      expect(ids(await ask({ filter: { year: { lt: 1817 } } }))).toEqual(['b2'])
      expect(ids(await ask({ q: 'jane', filter: { genre: 'classic', available: true } }))).toEqual([
        'b4',
      ])
    })

    it('sorts ascending and descending, by a number and by a sortable text field', async () => {
      const older = { year: { lt: 1965 } }
      const order = async (request: Partial<SearchRequest>) =>
        (await ask(request)).hits.map((x) => x.id)
      expect(await order({ filter: older, sort: { field: 'year', desc: false } })).toEqual([
        'b2',
        'b4',
        'b5',
      ])
      expect(await order({ filter: older, sort: { field: 'year', desc: true } })).toEqual([
        'b5',
        'b4',
        'b2',
      ])
      expect(
        await order({ filter: { genre: 'classic' }, sort: { field: 'title', desc: false } }),
      ).toEqual(['b2', 'b4'])
      expect(
        await order({ filter: { genre: 'classic' }, sort: { field: 'title', desc: true } }),
      ).toEqual(['b4', 'b2'])
    })

    it('pages: total counts every match, and pages do not overlap', async () => {
      const first = await ask({ sort: { field: 'year', desc: true }, page: 1, limit: 4 })
      const second = await ask({ sort: { field: 'year', desc: true }, page: 2, limit: 4 })
      expect(first.total).toBe(6)
      expect(second.total).toBe(6)
      expect(first.hits).toHaveLength(4)
      expect(second.hits).toHaveLength(2)
      expect(new Set([...first.hits, ...second.hits].map((x) => x.id)).size).toBe(6)
    })

    it('counts matches by a keyword field, over the filtered results', async () => {
      expect((await ask({ facets: ['genre'] })).facets).toEqual({ genre: { scifi: 4, classic: 2 } })
      expect((await ask({ facets: ['genre'], filter: { available: true } })).facets).toEqual({
        genre: { scifi: 3, classic: 1 },
      })
    })

    it('replaces a document with the same id (fields it no longer has are gone) and removes by id', async () => {
      await h().provider.upsert(
        index as never,
        [
          {
            id: 'b6',
            title: 'Dune Messiah',
            author: 'Frank Herbert',
            genre: 'scifi',
            year: 1969,
            available: true,
          },
        ] as never,
      )
      const replaced = (await ask({ q: 'messiah' })).hits[0] as Record<string, unknown>
      expect(replaced).toMatchObject({ id: 'b6', year: 1969 })
      expect(replaced.note).toBeUndefined()
      await h().provider.remove(index as never, ['b6', 'b2', 'never-there'])
      expect(ids(await ask())).toEqual(['b1', 'b3', 'b4', 'b5'])
    })
  })
}

/** Mail: a message goes out, and a failure is thrown so `mail.queue` can retry it. */
export function mailContract(
  name: string,
  setup:
    | ContractSetup<MailProvider>
    | (() => Promise<SendHarness<MailProvider>> | SendHarness<MailProvider>),
) {
  suite('Mail', name, setup as () => Promise<SendHarness<MailProvider>>, (h) => {
    const base = { to: 'asha@example.com', subject: 'Your book is due' }

    it('sends an html message and answers with nothing or an id', async () => {
      const result = await h().provider.send({ ...base, html: '<p>Return Dune by Friday.</p>' })
      if (result !== undefined) expect(['string', 'undefined']).toContain(typeof result.id)
    })

    it('sends a text-only message', async () => {
      await h().provider.send({ ...base, text: 'Return Dune by Friday.' })
    })

    it('sends to several recipients, with a sender, a reply-to and an idempotency key', async () => {
      await h().provider.send({
        ...base,
        to: ['asha@example.com', 'ravi@example.com'],
        html: '<p>Hello</p>',
        from: 'Library <library@example.com>',
        replyTo: 'help@example.com',
        idempotencyKey: unique('mail'),
      })
    })

    it('throws when the delivery fails', async () => {
      const { provider, failNext } = h()
      if (!failNext) return
      await failNext()
      await expect(provider.send({ ...base, html: '<p>x</p>' })).rejects.toBeDefined()
    })
  })
}

/** SMS: a text goes out, and a failure is thrown. */
export function smsContract(
  name: string,
  setup: () => Promise<SendHarness<SmsProvider>> | SendHarness<SmsProvider>,
) {
  suite('Sms', name, setup, (h) => {
    const message = { to: '+919876543210', template: 'due-reminder', variables: { title: 'Dune' } }

    it('sends a template with variables and answers with nothing or an id', async () => {
      const result = await h().provider.send(message)
      if (result !== undefined) expect(['string', 'undefined']).toContain(typeof result.id)
    })

    it('sends a template with no variables', async () => {
      await h().provider.send({ to: '+919876543210', template: 'due-reminder' })
    })

    it('throws when the delivery fails', async () => {
      const { provider, failNext } = h()
      if (!failNext) return
      await failNext()
      await expect(provider.send(message)).rejects.toBeDefined()
    })
  })
}

const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

/** Storage: bytes in, the same bytes out, deletion, and links. */
export function storageContract(name: string, setup: ContractSetup<StorageProvider>) {
  suite('Storage', name, setup, (h) => {
    const read = async (blob: Blob | null) =>
      blob ? [...new Uint8Array(await blob.arrayBuffer())] : null

    it('stores bytes under a key and returns the same bytes', async () => {
      const { provider } = h()
      const { key } = await provider.put(BYTES, { contentType: 'image/png' })
      expect(key.length).toBeGreaterThan(0)
      expect(await read(await provider.get(key))).toEqual([...BYTES])
      await provider.delete(key)
    })

    it('stores a Blob and remembers its content type', async () => {
      const { provider } = h()
      const { key } = await provider.put(new Blob([BYTES], { type: 'image/png' }))
      const blob = await provider.get(key)
      expect(blob?.type).toContain('image/png')
      await provider.delete(key)
    })

    it('puts a file in a folder', async () => {
      const { provider } = h()
      const { key } = await provider.put(BYTES, { folder: 'covers', contentType: 'image/png' })
      expect(key.startsWith('covers/')).toBe(true)
      expect(await read(await provider.get(key))).toEqual([...BYTES])
      await provider.delete(key)
    })

    it('uses the key it is given', async () => {
      const { provider } = h()
      const key = `fixed-${crypto.randomUUID()}`
      expect((await provider.put(BYTES, { key, contentType: 'image/png' })).key).toBe(key)
      expect(await read(await provider.get(key))).toEqual([...BYTES])
      await provider.delete(key)
    })

    it('answers null for a key that is not there', async () => {
      expect(await h().provider.get(`missing-${crypto.randomUUID()}`)).toBeNull()
    })

    it('deletes a file, and deleting a missing one is not an error', async () => {
      const { provider } = h()
      const { key } = await provider.put(BYTES, { contentType: 'image/png' })
      await provider.delete(key)
      expect(await provider.get(key)).toBeNull()
      await provider.delete(key)
    })

    it('makes a link for a stored file, private or public', async () => {
      const { provider } = h()
      const priv = await provider.put(BYTES, { contentType: 'image/png' })
      const pub = await provider.put(BYTES, { contentType: 'image/png', private: false })
      expect(await provider.signedUrl(priv.key, { expiresIn: 60 })).toContain(priv.key)
      expect(await provider.signedUrl(pub.key)).toContain(pub.key)
      await provider.delete(priv.key)
      await provider.delete(pub.key)
    })

    it('offers a direct upload when it can', async () => {
      const { provider } = h()
      if (!provider.presignUpload) return // optional method
      const { url } = await provider.presignUpload(`direct-${crypto.randomUUID()}`, {
        expiresIn: 60,
      })
      expect(url).toMatch(/^https?:\/\//)
    })
  })
}

/** What a queue provider's test says about it, and how work is let run. */
export interface QueueHarness extends ContractHarness<QueueProvider> {
  /**
   * Runs work that is due, for a provider that only runs jobs when asked (a test fake). Real queues
   * run their own workers: leave it out.
   */
  drain?(job: string): Promise<void> | void
  /** What the provider does. A feature left `false` skips the tests that need it. All default to `true`. */
  features?: { delay?: boolean; retry?: boolean; cancel?: boolean }
}

/** Queue: jobs run with their payload, wait for a delay, are cancelled by key, and are retried. */
export function queueContract(name: string, setup: () => Promise<QueueHarness> | QueueHarness) {
  suite('Queue', name, setup, (h) => {
    const wait = (check: () => boolean, job: string, ms = 8000) =>
      until(check, ms, () => h().drain?.(job))

    it('runs a job with its payload', async () => {
      const { provider } = h()
      const job = unique('payload')
      const seen: unknown[] = []
      await provider.process(job, (payload) => void seen.push(payload))
      await provider.add(job, { book: 'Dune', copies: [1, 2] })
      await provider.add(job, 7)
      expect(await wait(() => seen.length === 2, job)).toBe(true)
      expect(seen).toContainEqual({ book: 'Dune', copies: [1, 2] })
      expect(seen).toContain(7)
    })

    it('does not run a job before its delay', async () => {
      const { provider, features } = h()
      if (features?.delay === false) return
      const job = unique('delay')
      const seen: number[] = []
      await provider.process(job, () => void seen.push(Date.now()))
      const added = Date.now()
      await provider.add(job, null, { delay: 2 })
      await sleep(1000)
      expect(seen).toEqual([])
      expect(await wait(() => seen.length === 1, job, 8000)).toBe(true)
      expect((seen[0] ?? 0) - added).toBeGreaterThanOrEqual(1500)
    })

    it('cancels waiting jobs by key and leaves the others', async () => {
      const { provider, features } = h()
      if (features?.cancel === false) {
        // a broker that cannot find a message by key says so, rather than pretending
        await expect(provider.cancel('reminder-1')).rejects.toThrow()
        return
      }
      const job = unique('cancel')
      const seen: unknown[] = []
      await provider.process(job, (payload) => void seen.push(payload))
      const delay = h().features?.delay === false ? {} : { delay: 2 }
      await provider.add(job, 'cancelled', { key: 'reminder-1', ...delay })
      await provider.add(job, 'kept', { key: 'reminder-2', ...delay })
      await provider.cancel('reminder-1')
      expect(await wait(() => seen.length >= 1, job, 6000)).toBe(true)
      await sleep(500) // a cancelled job would run at the same moment as the kept one
      await h().drain?.(job)
      expect(seen).toEqual(['kept'])
    })

    it('retries a job that throws, up to its attempts', async () => {
      const { provider, features } = h()
      if (features?.retry === false) return
      const job = unique('retry')
      let calls = 0
      const retry = { attempts: 3, backoff: 'fixed' as const, delay: 1 }
      await provider.process(
        job,
        () => {
          calls++
          if (calls < 2) throw new Error('not yet')
        },
        { retry },
      )
      await provider.add(job, null, { retry })
      expect(await wait(() => calls >= 2, job, 12_000)).toBe(true)
      await sleep(1500)
      expect(calls).toBe(2) // it succeeded the second time, so there is no third run
    })
  })
}

/** ErrorTracker: `capture` takes any error and context, returns at once, and never throws. */
export function errorTrackerContract(name: string, setup: ContractSetup<ErrorTrackerProvider>) {
  suite('ErrorTracker', name, setup, (h) => {
    it('captures an Error with the context the framework passes', () => {
      const result = h().provider.capture(new Error('boom'), {
        status: 500,
        requestId: 'req-1',
        userId: 'member-1',
      })
      expect(result).toBeUndefined()
    })

    it('captures a job and an event failure', () => {
      h().provider.capture(new Error('job failed'), { job: 'send-reminder' })
      h().provider.capture(new Error('listener failed'), { event: 'loan.returned' })
    })

    it('captures with no context, and values that are not Errors', () => {
      const { provider } = h()
      provider.capture(new Error('plain'))
      provider.capture('a string')
      provider.capture({ code: 42 })
      provider.capture(undefined)
    })

    it('captures an error with a cause, and unusual context values', () => {
      h().provider.capture(new Error('outer', { cause: new Error('inner') }), {
        userId: undefined,
        nested: { a: [1, 2] },
        big: 'x'.repeat(10_000),
      })
    })
  })
}
