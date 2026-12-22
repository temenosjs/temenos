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
  AuditEntry,
  AuditStore,
  BrokerDelivery,
  BrokerMessage,
  BrokerOutcome,
  BrokerProvider,
  CacheProvider,
  Contract,
  ErrorTrackerProvider,
  FlagsProvider,
  ImplementationOf,
  MailProvider,
  NotificationRecord,
  NotificationStore,
  PushDevice,
  PushProvider,
  QueueProvider,
  SagaRecord,
  SagaStore,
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

    it('adds an amount at once with incrementBy', async () => {
      const { provider } = h()
      if (!provider.incrementBy) return // optional method
      const key = unique('by')
      expect(await provider.incrementBy(key, 3, { ttl: 30 })).toBe(3)
      expect(await provider.incrementBy(key, 2, { ttl: 30 })).toBe(5)
      if (provider.increment) expect(await provider.increment(key, { ttl: 30 })).toBe(6)
    })

    it('reads a counter back without changing it', async () => {
      const { provider } = h()
      if (!provider.increment || !provider.count) return // optional methods
      const key = unique('read')
      expect(await provider.count(key)).toBe(0)
      await provider.increment(key, { ttl: 30 })
      await provider.increment(key, { ttl: 30 })
      expect(await provider.count(key)).toBe(2)
      expect(await provider.count(key)).toBe(2)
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

    it('tells the handler which try it runs, so the last failure is known (ADR-137)', async () => {
      const { provider, features } = h()
      if (features?.retry === false) return
      const job = unique('attempt')
      const tries: (number | undefined)[] = []
      const retry = { attempts: 2, backoff: 'fixed' as const, delay: 1 }
      await provider.process(
        job,
        (_payload, run) => {
          tries.push(run?.attempt)
          throw new Error('always')
        },
        { retry },
      )
      await provider.add(job, null, { retry })
      expect(await wait(() => tries.length >= 2, job, 12_000)).toBe(true)
      await sleep(1500)
      // a provider that does not report the try still passes; `onFailure` then never runs
      if (tries.every((n) => n === undefined)) return
      expect(tries).toEqual([1, 2])
    })

    it('lists its jobs, runs a failed one again and removes one (ADR-160)', async () => {
      const { provider } = h()
      const { inspect } = provider
      if (!inspect) return // optional
      const job = unique('inspect')
      let broken = true
      const seen: unknown[] = []
      const retry = { attempts: 1, backoff: 'fixed' as const, delay: 1 }
      await provider.process(
        job,
        (payload) => {
          if (broken) throw new Error('out of ink')
          seen.push(payload)
        },
        { retry },
      )
      expect(await inspect.list({ job, state: 'failed', limit: 10 })).toEqual([])
      await provider.add(job, { book: 'Dune' }, { retry })
      const failed = async () => (await inspect.list({ job, state: 'failed', limit: 10 }))[0]
      const end = Date.now() + 8000
      while (!(await failed()) && Date.now() < end) await sleep(100)
      const found = await failed()
      expect(found).toMatchObject({
        job,
        state: 'failed',
        payload: { book: 'Dune' },
        attempts: 1,
        error: 'out of ink',
      })
      expect(found?.finishedAt).toBeInstanceOf(Date)
      const id = found?.id as string
      expect((await inspect.get(job, id))?.state).toBe('failed')
      broken = false
      expect(await inspect.retry(job, id)).toBe(true)
      expect(await wait(() => seen.length === 1, job)).toBe(true)
      expect(seen).toEqual([{ book: 'Dune' }])
      expect(await failed()).toBeUndefined()

      // delayed: listed first due first, page by page; one run now, one removed
      await provider.add(job, 'later', { delay: 7200, retry })
      await provider.add(job, 'sooner', { delay: 3600, retry, key: 'loan:7%' })
      const delayed = (offset = 0) => inspect.list({ job, state: 'delayed', limit: 1, offset })
      const [first] = await delayed()
      const [second] = await delayed(1)
      expect(first).toMatchObject({ payload: 'sooner', key: 'loan:7%', attempts: 0 })
      expect(second?.payload).toBe('later')
      const wait1h = (first?.runAt?.getTime() ?? 0) - Date.now()
      expect(Math.abs(wait1h - 3_600_000)).toBeLessThan(60_000)
      expect(await inspect.retry(job, first?.id as string)).toBe(true)
      expect(await wait(() => seen.length === 2, job)).toBe(true)
      expect(seen[1]).toBe('sooner')
      expect(await inspect.remove(job, second?.id as string)).toBe(true)
      expect(await inspect.remove(job, second?.id as string)).toBe(false)
      expect(await inspect.retry(job, second?.id as string)).toBe(false)
      expect(await delayed()).toEqual([])
      // a job or id it never saw is nobody, not an error
      expect(await inspect.get(job, 'nobody')).toBeUndefined()
      expect(await inspect.retry(job, 'nobody')).toBe(false)
      expect(await inspect.remove(unique('never'), 'nobody')).toBe(false)
    })

    it('counts the jobs that finished and failed for good (ADR-164)', async () => {
      const { provider } = h()
      const history = provider.inspect?.history
      if (!history) return // optional
      const job = unique('history')
      const retry = { attempts: 2, backoff: 'fixed' as const, delay: 1 }
      await provider.process(
        job,
        (payload) => {
          if (payload === 'bad') throw new Error('out of ink')
        },
        { retry },
      )
      const step = 30 * 60_000
      const read = async () => {
        const since = new Date((Math.floor(Date.now() / step) - 47) * step)
        const counts = await history(job, { since, minutes: 30 })
        for (const { at } of counts) {
          expect(at.getTime() % step).toBe(0)
          expect(Date.now() - at.getTime()).toBeLessThan(2 * step)
        }
        const sum = (of: 'done' | 'failed') => counts.reduce((n, c) => n + c[of], 0)
        return { done: sum('done'), failed: sum('failed') }
      }
      expect(await read()).toEqual({ done: 0, failed: 0 })
      for (const payload of ['good', 'bad', 'good']) await provider.add(job, payload, { retry })
      const end = Date.now() + 15_000
      for (
        let now = await read();
        now.done + now.failed < 3 && Date.now() < end;
        now = await read()
      )
        await sleep(100)
      // two tries of one job are one failure
      expect(await read()).toEqual({ done: 2, failed: 1 })
      // later figures only
      expect(await history(job, { since: new Date(Date.now() + step), minutes: 30 })).toEqual([])
    }, 20_000)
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

/**
 * Flags: values come back in the type of the declared default, and rules see who is asking. The
 * service under test must hold these flags:
 *
 * | Flag | Rule |
 * |---|---|
 * | `contract-on`, `contract-off` | on and off for everyone |
 * | `contract-limit` | the number `9` for everyone |
 * | `contract.theme` | the text `dark` for everyone |
 * | `contract-member` | on for the user `ada` only |
 * | `contract-tenant` | on for the tenant `north` only |
 * | `contract-plan` | on where the attribute `plan` is `pro` |
 */
export function flagsContract(name: string, setup: ContractSetup<FlagsProvider>) {
  suite('Flags', name, setup, (h) => {
    const ask = async (flag: string, fallback: boolean | number | string, context = {}) =>
      h().provider.evaluate(flag, context, fallback)

    it('switches a flag on and off, whatever its default', async () => {
      expect(await ask('contract-on', false, { userId: 'ada' })).toBe(true)
      expect(await ask('contract-off', true, { userId: 'ada' })).toBe(false)
    })

    it('answers when nobody is logged in', async () => {
      expect(await ask('contract-on', false)).toBe(true)
      expect(await ask('contract-off', true)).toBe(false)
    })

    it('gives a number and a text in their own type', async () => {
      expect(await ask('contract-limit', 5, { userId: 'ada' })).toBe(9)
      expect(await ask('contract.theme', 'plain', { userId: 'ada' })).toBe('dark')
    })

    it('leaves a flag it does not know to the default', async () => {
      const value = await ask('contract-missing', 'plain', { userId: 'ada' })
      expect([undefined, 'plain']).toContain(value as string | undefined)
    })

    it('tells users, tenants and attributes apart', async () => {
      expect(await ask('contract-member', false, { userId: 'ada' })).toBe(true)
      expect(await ask('contract-member', false, { userId: 'bob' })).toBe(false)
      expect(await ask('contract-tenant', false, { userId: 'bob', tenantId: 'north' })).toBe(true)
      expect(await ask('contract-tenant', false, { userId: 'bob', tenantId: 'south' })).toBe(false)
      const plan = (value: string) => ({ userId: 'bob', attributes: { plan: value } })
      expect(await ask('contract-plan', false, plan('pro'))).toBe(true)
      expect(await ask('contract-plan', false, plan('free'))).toBe(false)
    })
  })
}

/** What a broker's test hands to `brokerContract`. */
export interface BrokerHarness extends ContractHarness<BrokerProvider> {
  /** How long a test waits for a delivery. Default 8 s. */
  timeoutMs?: number
}

/**
 * Broker: every group gets every message, the instances of a group share them, a duplicate id is
 * dropped, an ordered subscription keeps the order of each key, the outcomes `retry` and `dead` are applied, dead letters can be retried and discarded,
 * and a group keeps receiving while none of its instances is connected.
 */
export function brokerContract(name: string, setup: () => Promise<BrokerHarness> | BrokerHarness) {
  suite('Broker', name, setup, (h) => {
    const wait = (check: () => boolean) => until(check, h().timeoutMs ?? 8000)
    const message = (topic: string, payload: unknown = { loanId: 'l-1' }): BrokerMessage => ({
      id: crypto.randomUUID(),
      topic,
      type: topic.replace(/\.v\d+$/, ''),
      version: 1,
      occurredAt: new Date().toISOString(),
      source: 'loans',
      requestId: 'req-1',
      actor: 'member-7',
      headers: { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
      payload,
    })
    const topicName = () => `contract.${crypto.randomUUID().slice(0, 8)}.loan-opened.v1`
    const ack = async (): Promise<BrokerOutcome> => ({ type: 'ack' })

    it('answers ping', async () => {
      await h().provider.ping()
    })

    it('delivers the message unchanged to a subscribed group', async () => {
      const { provider } = h()
      const topic = topicName()
      const seen: BrokerDelivery[] = []
      const sub = await provider.subscribe(
        { topic, group: 'notifications', prefetch: 5 },
        async (d) => {
          seen.push(d)
          return { type: 'ack' }
        },
      )
      const sent = message(topic, {
        loanId: 'l-1',
        dueAt: '2026-12-31T00:00:00.000Z',
        copies: [1, 2],
      })
      await provider.publish(sent)
      expect(await wait(() => seen.length === 1)).toBe(true)
      expect(seen[0]?.message).toEqual(sent)
      expect(seen[0]?.attempt).toBe(1)
      await sub.close()
    })

    it('gives every group each message, and splits a group between its instances', async () => {
      const { provider } = h()
      const topic = topicName()
      const a: string[] = []
      const b: string[] = []
      const billing: string[] = []
      const subs = await Promise.all([
        provider.subscribe({ topic, group: 'notifications', prefetch: 5 }, async (d) => {
          a.push(d.message.id)
          return { type: 'ack' }
        }),
        provider.subscribe({ topic, group: 'notifications', prefetch: 5 }, async (d) => {
          b.push(d.message.id)
          return { type: 'ack' }
        }),
        provider.subscribe({ topic, group: 'billing', prefetch: 5 }, async (d) => {
          billing.push(d.message.id)
          return { type: 'ack' }
        }),
      ])
      const sent = Array.from({ length: 20 }, () => message(topic))
      for (const m of sent) await provider.publish(m)
      expect(await wait(() => a.length + b.length === 20 && billing.length === 20)).toBe(true)
      await sleep(300)
      expect(new Set([...a, ...b]).size).toBe(20)
      expect(a.length + b.length).toBe(20)
      expect(new Set(billing)).toEqual(new Set(sent.map((m) => m.id)))
      await Promise.all(subs.map((s) => s.close()))
    })

    it('drops a second publish with the same id', async () => {
      const { provider } = h()
      const topic = topicName()
      const seen: string[] = []
      const sub = await provider.subscribe(
        { topic, group: 'notifications', prefetch: 5 },
        async (d) => {
          seen.push(d.message.id)
          return { type: 'ack' }
        },
      )
      const sent = message(topic)
      await provider.publish(sent)
      await provider.publish(sent)
      expect(await wait(() => seen.length >= 1)).toBe(true)
      await sleep(500)
      expect(seen).toEqual([sent.id])
      await sub.close()
    })

    it('redelivers after the delay a retry asks for, counting attempts', async () => {
      const { provider } = h()
      const topic = topicName()
      const times: { attempt: number; at: number }[] = []
      const sub = await provider.subscribe(
        { topic, group: 'notifications', prefetch: 5 },
        async (d) => {
          times.push({ attempt: d.attempt, at: Date.now() })
          return d.attempt < 3 ? { type: 'retry', delayMs: 400 } : { type: 'ack' }
        },
      )
      await provider.publish(message(topic))
      expect(await wait(() => times.length === 3)).toBe(true)
      expect(times.map((t) => t.attempt)).toEqual([1, 2, 3])
      for (let i = 1; i < times.length; i++) {
        expect((times[i]?.at ?? 0) - (times[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(300)
      }
      await sleep(600)
      expect(times.length).toBe(3)
      await sub.close()
    })

    it('treats a handler that throws as a retry', async () => {
      const { provider } = h()
      const topic = topicName()
      const attempts: number[] = []
      const sub = await provider.subscribe(
        { topic, group: 'notifications', prefetch: 5 },
        async (d) => {
          attempts.push(d.attempt)
          if (d.attempt === 1) throw new Error('boom')
          return { type: 'ack' }
        },
      )
      await provider.publish(message(topic))
      expect(await wait(() => attempts.length === 2)).toBe(true)
      expect(attempts).toEqual([1, 2])
      await sub.close()
    })

    it('moves a dead message to the dead-letter queue, then retries it for its group only', async () => {
      const { provider } = h()
      const topic = topicName()
      const group = `notifications-${crypto.randomUUID().slice(0, 8)}`
      let fail = true
      const seen: BrokerDelivery[] = []
      const billing: string[] = []
      const subs = [
        await provider.subscribe({ topic, group, prefetch: 5 }, async (d) => {
          seen.push(d)
          return fail ? { type: 'dead', reason: 'listener: no such member' } : { type: 'ack' }
        }),
        await provider.subscribe({ topic, group: `billing-${group}`, prefetch: 5 }, async (d) => {
          billing.push(d.message.id)
          return { type: 'ack' }
        }),
      ]
      const sent = message(topic)
      await provider.publish(sent)
      expect(await wait(() => seen.length === 1 && billing.length === 1)).toBe(true)
      let letters: Awaited<ReturnType<BrokerProvider['deadLetters']['list']>> = []
      expect(
        await until(
          () => letters.length === 1,
          h().timeoutMs ?? 8000,
          async () => {
            letters = await provider.deadLetters.list({ group })
          },
        ),
      ).toBe(true)
      const [letter] = letters
      expect(letter?.message).toEqual(sent)
      expect(letter?.group).toBe(group)
      expect(letter?.reason).toBe('listener: no such member')
      expect(letter?.attempts).toBe(1)
      expect(await provider.deadLetters.count({ group })).toBe(1)

      fail = false
      expect(await provider.deadLetters.retry(letter?.id as string)).toBe(true)
      expect(await wait(() => seen.length === 2)).toBe(true)
      expect(seen[1]?.message.id).toBe(sent.id)
      expect(seen[1]?.attempt).toBe(1)
      await sleep(300)
      expect(billing).toEqual([sent.id])
      expect(await provider.deadLetters.count({ group })).toBe(0)
      expect(await provider.deadLetters.retry(letter?.id as string)).toBe(false)
      await Promise.all(subs.map((s) => s.close()))
    })

    it('discards a dead letter', async () => {
      const { provider } = h()
      const topic = topicName()
      const group = `notifications-${crypto.randomUUID().slice(0, 8)}`
      const sub = await provider.subscribe({ topic, group, prefetch: 5 }, async () => ({
        type: 'dead',
        reason: 'bad',
      }))
      await provider.publish(message(topic))
      let count = 0
      expect(
        await until(
          () => count === 1,
          h().timeoutMs ?? 8000,
          async () => {
            count = await provider.deadLetters.count({ group })
          },
        ),
      ).toBe(true)
      const [letter] = await provider.deadLetters.list({ group })
      expect(await provider.deadLetters.discard(letter?.id as string)).toBe(true)
      expect(await provider.deadLetters.count({ group })).toBe(0)
      expect(await provider.deadLetters.discard(letter?.id as string)).toBe(false)
      await sub.close()
    })

    it('keeps messages for a group while none of its instances is connected', async () => {
      const { provider } = h()
      const topic = topicName()
      const first = await provider.subscribe({ topic, group: 'notifications', prefetch: 5 }, ack)
      await first.close()
      const sent = message(topic)
      await provider.publish(sent)
      const seen: string[] = []
      const second = await provider.subscribe(
        { topic, group: 'notifications', prefetch: 5 },
        async (d) => {
          seen.push(d.message.id)
          return { type: 'ack' }
        },
      )
      expect(await wait(() => seen.length === 1)).toBe(true)
      expect(seen).toEqual([sent.id])
      await second.close()
    })

    it('stops delivering after close and finishes the deliveries in progress', async () => {
      const { provider } = h()
      const topic = topicName()
      let finished = 0
      let started = 0
      const sub = await provider.subscribe(
        { topic, group: 'notifications', prefetch: 5 },
        async () => {
          started++
          await sleep(200)
          finished++
          return { type: 'ack' }
        },
      )
      await provider.publish(message(topic))
      expect(await wait(() => started === 1)).toBe(true)
      await sub.close()
      expect(finished).toBe(1)
      await provider.publish(message(topic))
      await sleep(500)
      expect(started).toBe(1)
    })

    it('delivers the messages of one key in order, a retry holding back only that key', async () => {
      const { provider } = h()
      const topic = topicName()
      const group = `notifications-${crypto.randomUUID().slice(0, 8)}`
      const seen: string[] = []
      let failedOnce = false
      const sub = await provider.subscribe(
        { topic, group, prefetch: 10, ordered: true },
        async (d) => {
          const { n } = d.message.payload as { n: number }
          if (d.message.key === 'l-1' && n === 1 && !failedOnce) {
            failedOnce = true
            return { type: 'retry', delayMs: 600 }
          }
          seen.push(`${d.message.key}:${n}`)
          return { type: 'ack' }
        },
      )
      const keys = ['l-1', 'l-2', 'l-3', 'l-4', 'l-5', 'l-6']
      for (let n = 0; n < 4; n++) {
        for (const key of keys) {
          await provider.publish({ ...message(topic, { loanId: key, n }), key })
        }
      }
      expect(await wait(() => seen.length === 24)).toBe(true)
      for (const key of keys) {
        expect(seen.filter((s) => s.startsWith(`${key}:`))).toEqual(
          [0, 1, 2, 3].map((n) => `${key}:${n}`),
        )
      }
      // other keys did not wait for l-1's retry (a broker that partitions keys may hold a few)
      const waited = keys.filter((key) => seen.indexOf(`${key}:3`) > seen.indexOf('l-1:1'))
      expect(waited.length).toBeLessThan(keys.length - 1)
      await sub.close()
    })

    it('reports the backlog of a group (when it offers one)', async () => {
      const { provider } = h()
      if (!provider.backlog) return
      const topic = topicName()
      const group = `reports-${crypto.randomUUID().slice(0, 8)}`
      const first = await provider.subscribe({ topic, group, prefetch: 5 }, ack)
      await first.close()
      expect((await provider.backlog({ topic, group })).pending).toBe(0)
      for (let i = 0; i < 3; i++) await provider.publish(message(topic))
      let backlog = await provider.backlog({ topic, group })
      expect(
        await until(
          () => backlog.pending === 3,
          h().timeoutMs ?? 8000,
          async () => {
            backlog = (await provider.backlog?.({ topic, group })) ?? backlog
          },
        ),
      ).toBe(true)
      if (backlog.oldestAt) expect(Date.now() - backlog.oldestAt.getTime()).toBeLessThan(60_000)
      const second = await provider.subscribe({ topic, group, prefetch: 5 }, ack)
      expect(
        await until(
          () => backlog.pending === 0,
          h().timeoutMs ?? 8000,
          async () => {
            backlog = (await provider.backlog?.({ topic, group })) ?? backlog
          },
        ),
      ).toBe(true)
      await second.close()
    })

    it('replays the messages it keeps, oldest first (when it offers replay)', async () => {
      const { provider } = h()
      if (!provider.replay) return
      const topic = topicName()
      const sent = [
        message(topic, { loanId: 'l-1' }),
        { ...message(topic, { loanId: 'l-2' }), key: 'l-2' },
      ]
      for (const m of sent) await provider.publish(m)
      await sleep(50)
      const since = new Date()
      await sleep(50)
      const later = message(topic, { loanId: 'l-3' })
      await provider.publish(later)
      const all: BrokerMessage[] = []
      expect(await provider.replay({ topic }, async (m) => void all.push(m))).toBe(3)
      expect(all.map((m) => m.id)).toEqual([...sent, later].map((m) => m.id))
      expect(all[0]).toEqual(sent[0] as BrokerMessage)
      const recent: string[] = []
      await provider.replay({ topic, since }, async (m) => void recent.push(m.id))
      expect(recent).toEqual([later.id])
      expect(await provider.replay({ topic: topicName() }, async () => undefined)).toBe(0)
    })

    it('runs at most prefetch deliveries at once per subscription', async () => {
      const { provider } = h()
      const topic = topicName()
      let running = 0
      let most = 0
      let done = 0
      const sub = await provider.subscribe(
        { topic, group: 'notifications', prefetch: 2 },
        async () => {
          running++
          most = Math.max(most, running)
          await sleep(100)
          running--
          done++
          return { type: 'ack' }
        },
      )
      for (let i = 0; i < 6; i++) await provider.publish(message(topic))
      expect(await wait(() => done === 6)).toBe(true)
      expect(most).toBeLessThanOrEqual(2)
      await sub.close()
    })
  })
}

/** What `sagaStoreContract` needs: a clean store, and a way to run work in a transaction. */
export interface SagaStoreHarness {
  /** The store under test, empty or holding only other tests' sagas. */
  readonly store: SagaStore
  /**
   * Runs `fn` in a database transaction with its handle, and rolls it back when `rollback` is
   * true (resolving normally). Leave it out for a store that has no transactions.
   */
  transaction?(fn: (tx: unknown) => Promise<void>, rollback: boolean): Promise<void>
}

/**
 * Saga store (`DatabaseProvider.sagas`): a record comes back as it was stored, an id is stored
 * once, `update` checks the version, `due` and `list` find the right sagas, and writes made with a
 * transaction handle commit and roll back with it.
 */
export function sagaStoreContract(
  name: string,
  setup: () => Promise<SagaStoreHarness> | SagaStoreHarness,
) {
  describe(`SagaStore contract: ${name}`, () => {
    let harness: SagaStoreHarness | undefined
    beforeAll(async () => {
      harness = await setup()
    })
    const h = () => harness as SagaStoreHarness
    const at = (offsetMs: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + offsetMs)
    const record = (overrides: Partial<SagaRecord> = {}): SagaRecord => ({
      id: `saga-${crypto.randomUUID()}`,
      name: 'borrow-book',
      status: 'running',
      step: 0,
      input: { memberId: 'm-1', bookId: 'b-1', copies: [1, 2] },
      results: {},
      attempts: 0,
      error: null,
      deadline: null,
      wakeAt: at(-60_000),
      leaseOwner: null,
      version: 1,
      requestId: 'req-1',
      actor: 'member-7',
      tenantId: null,
      received: null,
      log: [],
      createdAt: at(0),
      updatedAt: at(0),
      ...overrides,
    })

    it('stores a saga once and gives it back unchanged', async () => {
      const saga = record({
        deadline: at(120_000),
        results: { reserve: { copyId: 'c-1' }, check: null },
        log: [{ step: 'reserve', outcome: 'done', at: at(0).toISOString() }],
      })
      expect(await h().store.insert(undefined, saga)).toBe(true)
      expect(await h().store.insert(undefined, { ...saga, step: 5 })).toBe(false)
      expect(await h().store.get(saga.id)).toEqual(saga)
      expect(await h().store.get('saga-that-does-not-exist')).toBeUndefined()
    })

    it('updates only from the version it expects', async () => {
      const saga = record()
      await h().store.insert(undefined, saga)
      const next: SagaRecord = { ...saga, step: 1, version: 2, results: { reserve: 'copy-1' } }
      expect(await h().store.update(undefined, next, 1)).toBe(true)
      // a second writer that read version 1 loses
      expect(await h().store.update(undefined, { ...saga, step: 7, version: 2 }, 1)).toBe(false)
      expect(await h().store.get(saga.id)).toEqual(next)
    })

    it('finds the sagas that are due, oldest first', async () => {
      const name = `due-${crypto.randomUUID().slice(0, 8)}`
      const late = record({ name, wakeAt: at(-30_000) })
      const later = record({ name, wakeAt: at(-10_000) })
      const future = record({ name, wakeAt: at(60_000) })
      const never = record({ name, status: 'waiting', wakeAt: null })
      const done = record({ name, status: 'done', wakeAt: at(-50_000) })
      for (const saga of [later, future, never, done, late]) await h().store.insert(undefined, saga)
      const due = (await h().store.due({ now: at(0), limit: 1000 })).filter((s) => s.name === name)
      expect(due.map((s) => s.id)).toEqual([late.id, later.id])
      expect((await h().store.due({ now: at(0), limit: 1 })).length).toBe(1)
    })

    it('lists sagas newest first, by name and status', async () => {
      const name = `list-${crypto.randomUUID().slice(0, 8)}`
      const first = record({ name, createdAt: at(-2000), status: 'done' })
      const second = record({ name, createdAt: at(-1000), status: 'failed' })
      const third = record({ name, createdAt: at(0), status: 'running' })
      for (const saga of [second, third, first]) await h().store.insert(undefined, saga)
      const all = await h().store.list({ name, limit: 10 })
      expect(all.map((s) => s.id)).toEqual([third.id, second.id, first.id])
      const stuck = await h().store.list({ name, status: ['failed', 'running'], limit: 10 })
      expect(stuck.map((s) => s.id)).toEqual([third.id, second.id])
      expect((await h().store.list({ name, limit: 1 })).map((s) => s.id)).toEqual([third.id])
    })

    it('writes with a transaction handle commit and roll back with it', async () => {
      const transaction = h().transaction
      if (!transaction) return
      const kept = record()
      const dropped = record()
      await transaction(
        (tx) =>
          h()
            .store.insert(tx, kept)
            .then(() => undefined),
        false,
      )
      await transaction(
        (tx) =>
          h()
            .store.insert(tx, dropped)
            .then(() => undefined),
        true,
      )
      expect(await h().store.get(kept.id)).toEqual(kept)
      expect(await h().store.get(dropped.id)).toBeUndefined()
      await transaction(async (tx) => {
        expect(await h().store.update(tx, { ...kept, step: 3, version: 2 }, 1)).toBe(true)
      }, true)
      expect((await h().store.get(kept.id))?.step).toBe(0)
    })
  })
}

/** What `auditStoreContract` needs: a store, and a way to run work in a transaction. */
export interface AuditStoreHarness {
  /** The store under test, empty or holding only other tests' entries. */
  readonly store: AuditStore
  /**
   * Runs `fn` in a database transaction with its handle, and rolls it back when `rollback` is
   * true (resolving normally).
   */
  transaction(fn: (tx: unknown) => Promise<void>, rollback: boolean): Promise<void>
}

/**
 * Audit store (`DatabaseProvider.audit`): an entry comes back as it was written, every filter
 * narrows, pages follow the ids, tenants stay apart, old entries can be deleted, and entries
 * written with a transaction handle commit and roll back with it.
 */
export function auditStoreContract(
  name: string,
  setup: () => Promise<AuditStoreHarness> | AuditStoreHarness,
) {
  describe(`AuditStore contract: ${name}`, () => {
    let harness: AuditStoreHarness | undefined
    beforeAll(async () => {
      harness = await setup()
    })
    const h = () => harness as AuditStoreHarness
    const unique = () => crypto.randomUUID().slice(0, 8)
    const entry = (overrides: Partial<AuditEntry> = {}): AuditEntry => ({
      id: Bun.randomUUIDv7(),
      action: 'loan.returned',
      actorId: 'member-7',
      apiKeyId: null,
      target: { type: 'loan', id: 'l-1' },
      changes: null,
      meta: null,
      requestId: 'req-1',
      ip: '203.0.113.7',
      tenantId: null,
      createdAt: new Date(Math.floor(Date.now() / 1000) * 1000),
      ...overrides,
    })
    const ids = (entries: readonly AuditEntry[]) => entries.map((e) => e.id)

    it('gives entries back as they were written', async () => {
      const actorId = `a-${unique()}`
      const full = entry({
        actorId,
        apiKeyId: 'key-1',
        tenantId: 'acme',
        changes: {
          title: { from: 'Emma', to: 'Emma\'s \\ "2nd" é' },
          tags: { to: ['a', 1, null] },
        },
        meta: { reason: 'damaged', nested: { ok: true } },
      })
      const bare = entry({ actorId, target: null, requestId: null, ip: null })
      await h().store.write(undefined, [full, bare])
      expect(await h().store.list(undefined, { actorId }, 10)).toEqual([bare, full])
      await h().store.write(undefined, [])
    })

    it('narrows by every filter', async () => {
      const type = `t-${unique()}`
      const at = (ms: number) => new Date(1_700_000_000_000 + ms)
      const one = entry({ target: { type, id: '1' }, createdAt: at(0) })
      const two = entry({
        target: { type, id: '2' },
        actorId: 'member-8',
        action: 'loan.opened',
        requestId: 'req-2',
        createdAt: at(1000),
      })
      await h().store.write(undefined, [one, two])
      const list = async (filter: object) =>
        ids(await h().store.list(undefined, { targetType: type, ...filter }, 10))
      expect(await list({})).toEqual([two.id, one.id])
      expect(await list({ targetId: '1' })).toEqual([one.id])
      expect(await list({ actorId: 'member-8' })).toEqual([two.id])
      expect(await list({ action: 'loan.opened' })).toEqual([two.id])
      expect(await list({ requestId: 'req-1' })).toEqual([one.id])
      expect(await list({ from: at(1000) })).toEqual([two.id])
      expect(await list({ to: at(0) })).toEqual([one.id])
      expect(await list({ from: at(0), to: at(1000) })).toEqual([two.id, one.id])
      expect(await list({ beforeId: two.id })).toEqual([one.id])
    })

    it('keeps tenants apart', async () => {
      const type = `t-${unique()}`
      const [acme, zed, none] = ['acme', 'zed', null].map((tenantId) =>
        entry({ tenantId, target: { type, id: '1' } }),
      ) as [AuditEntry, AuditEntry, AuditEntry]
      await h().store.write(undefined, [acme, zed, none])
      const list = async (filter: object) =>
        ids(await h().store.list(undefined, { targetType: type, ...filter }, 10))
      expect(await list({ tenantId: 'acme' })).toEqual([acme.id])
      expect(await list({ tenantId: null })).toEqual([none.id])
      expect(await list({})).toHaveLength(3)
    })

    it('writes many entries and returns no more than asked, newest first', async () => {
      const actorId = `a-${unique()}`
      const many = Array.from({ length: 1200 }, () => entry({ actorId }))
      await h().store.write(undefined, many)
      expect(ids(await h().store.list(undefined, { actorId }, 3))).toEqual(
        ids(many).slice(-3).reverse(),
      )
      expect(await h().store.list(undefined, { actorId }, 5000)).toHaveLength(1200)
    })

    it('deletes old entries, of one tenant when asked', async () => {
      const tenantId = `t-${unique()}`
      const other = `t-${unique()}`
      const old = new Date(Date.now() - 86_400_000)
      await h().store.write(undefined, [
        ...Array.from({ length: 700 }, () => entry({ tenantId, createdAt: old })),
        entry({ tenantId }),
        entry({ tenantId: other, createdAt: old }),
      ])
      const before = new Date(Date.now() - 3_600_000)
      expect(await h().store.deleteBefore(undefined, before, { tenantId })).toBe(700)
      expect(await h().store.list(undefined, { tenantId }, 10)).toHaveLength(1)
      expect(await h().store.list(undefined, { tenantId: other }, 10)).toHaveLength(1)
      expect(await h().store.deleteBefore(undefined, before, {})).toBeGreaterThanOrEqual(1)
      expect(await h().store.list(undefined, { tenantId: other }, 10)).toHaveLength(0)
    })

    it('commits and rolls back with the transaction it is given', async () => {
      const kept = entry({ actorId: `a-${unique()}` })
      const dropped = entry({ actorId: `a-${unique()}` })
      const find = (tx: unknown, e: AuditEntry) =>
        h().store.list(tx, { actorId: e.actorId as string }, 10)
      await h().transaction((tx) => h().store.write(tx, [kept]), false)
      await h().transaction(async (tx) => {
        await h().store.write(tx, [dropped])
        // read in the same transaction, it is already there
        expect(await find(tx, dropped)).toHaveLength(1)
      }, true)
      expect(await find(undefined, kept)).toHaveLength(1)
      expect(await find(undefined, dropped)).toHaveLength(0)
    })
  })
}

/** What `notificationStoreContract` needs: a store, and a way to run work in a transaction. */
export interface NotificationStoreHarness {
  /** The store under test, empty or holding only other tests' rows. */
  readonly store: NotificationStore
  /**
   * Runs `fn` in a database transaction with its handle, and rolls it back when `rollback` is
   * true (resolving normally). Leave it out for a store that has no transactions.
   */
  transaction?(fn: (tx: unknown) => Promise<void>, rollback: boolean): Promise<void>
}

/**
 * Notification store (`DatabaseProvider.notifications`): records come back as stored, a key is
 * stored once per user, tenants stay apart, and preferences and devices replace earlier ones.
 */
export function notificationStoreContract(
  name: string,
  setup: () => Promise<NotificationStoreHarness> | NotificationStoreHarness,
) {
  describe(`NotificationStore contract: ${name}`, () => {
    let harness: NotificationStoreHarness | undefined
    beforeAll(async () => {
      harness = await setup()
    })
    const store = () => (harness as NotificationStoreHarness).store
    const someone = () => `user-${crypto.randomUUID()}`
    const record = (
      userId: string,
      more: Partial<NotificationRecord> = {},
    ): NotificationRecord => ({
      id: Bun.randomUUIDv7(),
      userId,
      tenantId: null,
      type: 'loan-due',
      title: '"Dune" is due',
      body: null,
      url: null,
      data: {},
      inApp: true,
      dedupeKey: null,
      readAt: null,
      createdAt: new Date(),
      ...more,
    })
    const mine = (userId: string, tenantId: string | null = null) => ({ userId, tenantId })

    it('gives a record back unchanged, newest first, page by page', async () => {
      const userId = someone()
      const full = record(userId, {
        body: "Return it by 5 Jan.\nIt's late 📚",
        url: '/loans/1?a=b',
        data: { loanId: 1, tags: ['x'], note: null },
        readAt: new Date(1_800_000_000_123),
        dedupeKey: 'k',
      })
      const rest = [record(userId), record(userId)]
      expect(await store().insert(undefined, [full, ...rest])).toHaveLength(3)
      const all = await store().list(undefined, { ...mine(userId), limit: 10 })
      expect(all.map((r) => r.id)).toEqual([rest[1]?.id, rest[0]?.id, full.id] as string[])
      expect(all[2]).toEqual(full)
      const page = await store().list(undefined, { ...mine(userId), limit: 1 })
      const next = await store().list(undefined, {
        ...mine(userId),
        limit: 1,
        before: page[0]?.id as string,
      })
      expect(next[0]?.id).toBe(rest[0]?.id as string)
      expect(
        await store().list(undefined, { ...mine(userId), unread: true, limit: 10 }),
      ).toHaveLength(2)
    })

    it('stores a key once per user, and resolves only the ids it stored', async () => {
      const [ada, ravi] = [someone(), someone()]
      const first = record(ada, { dedupeKey: 'due:1' })
      expect(await store().insert(undefined, [first])).toEqual([first.id])
      const again = record(ada, { dedupeKey: 'due:1' })
      const other = record(ravi, { dedupeKey: 'due:1' })
      const none = record(ada)
      const stored = await store().insert(undefined, [again, other, none])
      expect(stored.sort()).toEqual([other.id, none.id].sort())
    })

    it('counts, marks read and removes only what the owner sees', async () => {
      const [ada, ravi] = [someone(), someone()]
      const rows = [record(ada), record(ada), record(ada, { inApp: false }), record(ravi)]
      await store().insert(undefined, rows)
      const ids = rows.map((r) => r.id)
      expect(await store().unread(undefined, mine(ada))).toBe(2)
      const at = new Date()
      expect(await store().markRead(undefined, { ...mine(ada), ids: ids.slice(0, 1), at })).toBe(1)
      expect(await store().markRead(undefined, { ...mine(ada), at })).toBe(1)
      expect(await store().markRead(undefined, { ...mine(ada), at })).toBe(0)
      expect(await store().unread(undefined, mine(ravi))).toBe(1)
      expect(await store().remove(undefined, { ...mine(ada), id: ids[3] as string })).toBe(false)
      expect(await store().remove(undefined, { ...mine(ada), id: ids[0] as string })).toBe(true)
      expect(await store().list(undefined, { ...mine(ada), limit: 10 })).toHaveLength(1)
    })

    it('shows a tenant its own notifications and those of no tenant', async () => {
      const userId = someone()
      const [north, south, none] = [
        record(userId, { tenantId: 'north' }),
        record(userId, { tenantId: 'south' }),
        record(userId),
      ]
      await store().insert(undefined, [north, south, none])
      const seen = async (tenantId: string | null) =>
        (await store().list(undefined, { ...mine(userId, tenantId), limit: 10 })).map((r) => r.id)
      expect(await seen('north')).toEqual([none.id, north.id])
      expect(await seen(null)).toEqual([none.id])
      expect(await store().remove(undefined, { ...mine(userId, 'north'), id: south.id })).toBe(
        false,
      )
    })

    it('prunes what is older', async () => {
      const userId = someone()
      const old = record(userId, { createdAt: new Date(Date.now() - 400 * 86_400_000) })
      const recent = record(userId)
      await store().insert(undefined, [old, recent])
      expect(await store().prune(new Date(Date.now() - 300 * 86_400_000))).toBeGreaterThan(0)
      const left = await store().list(undefined, { ...mine(userId), limit: 10 })
      expect(left.map((r) => r.id)).toEqual([recent.id])
    })

    it('keeps the latest choice of a preference', async () => {
      const [ada, ravi] = [someone(), someone()]
      const choice = { userId: ada, category: 'loans', channel: 'email' as const }
      await store().setPreference(undefined, { ...choice, enabled: false })
      await store().setPreference(undefined, { ...choice, enabled: true })
      await store().setPreference(undefined, { ...choice, userId: ravi, enabled: false })
      const found = await store().preferences(undefined, [ada, ravi])
      expect(found).toHaveLength(2)
      expect(found).toContainEqual({ ...choice, enabled: true })
      expect(found).toContainEqual({ ...choice, userId: ravi, enabled: false })
    })

    it('keeps one row per device, for whoever registered it last', async () => {
      const [ada, ravi] = [someone(), someone()]
      const device: PushDevice = {
        id: crypto.randomUUID(),
        userId: ada,
        platform: 'web',
        token: 'https://push.example/1',
        keys: { p256dh: 'p', auth: 'a' },
        updatedAt: new Date(1_800_000_000_000),
      }
      const phone: PushDevice = {
        ...device,
        id: crypto.randomUUID(),
        platform: 'ios',
        token: 'token',
        keys: null,
        updatedAt: new Date(1_800_000_001_000),
      }
      await store().saveDevice(undefined, device)
      await store().saveDevice(undefined, phone)
      expect(await store().devices(undefined, [ada, ravi])).toEqual([phone, device])
      await store().saveDevice(undefined, { ...device, userId: ravi })
      expect(await store().devices(undefined, [ada])).toEqual([phone])
      expect(await store().removeDevice(undefined, { userId: ada, id: device.id })).toBe(false)
      expect(await store().removeDevice(undefined, { userId: ravi, id: device.id })).toBe(true)
      expect(await store().devices(undefined, [ravi])).toEqual([])
    })

    it('writes with a transaction handle commit and roll back with it', async () => {
      const transaction = harness?.transaction
      if (!transaction) return
      const userId = someone()
      const insert = (tx: unknown) =>
        store()
          .insert(tx, [record(userId)])
          .then(() => undefined)
      await transaction(insert, true)
      expect(await store().unread(undefined, mine(userId))).toBe(0)
      await transaction(insert, false)
      expect(await store().unread(undefined, mine(userId))).toBe(1)
    })
  })
}

/** Push: a message goes out to a phone or a browser, and a failure is thrown. */
export function pushContract(
  name: string,
  setup: () =>
    | Promise<SendHarness<PushProvider> & { device: PushDevice }>
    | (SendHarness<PushProvider> & { device: PushDevice }),
) {
  suite('Push', name, setup, (h) => {
    const device = () => (h() as unknown as { device: PushDevice }).device
    const message = { title: '"Dune" is due', body: 'Return it by 5 Jan.', url: '/loans/1' }

    it('accepts its own kind of device', () => {
      expect(h().provider.accepts?.(device()) ?? true).toBe(true)
    })

    it('sends a message and answers with nothing or an id', async () => {
      const result = await h().provider.send(device(), { ...message, tag: 't', data: { a: 'b' } })
      if (result !== undefined) expect(['string', 'undefined']).toContain(typeof result.id)
      expect(result?.gone ?? false).toBe(false)
    })

    it('sends a title alone', async () => {
      await h().provider.send(device(), { title: 'Hello' })
    })

    it('throws when the delivery fails', async () => {
      const { provider, failNext } = h()
      if (!failNext) return
      await failNext()
      await expect(provider.send(device(), message)).rejects.toBeDefined()
    })
  })
}
