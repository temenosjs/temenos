import { describe, expect, it, spyOn } from 'bun:test'
import { createApp, logger } from '../src'
import {
  currentUser,
  generateRequestId,
  getContext,
  requireContext,
  resolveRequestId,
  runWithContext,
  setTenant,
  setUser,
  withContextOverride,
} from '../src/context'
import { TemenosConfigError } from '../src/errors/config-error'
import { currentRegistry } from '../src/plugins/registry'

describe('runWithContext', () => {
  it('exposes requestId, a null user and tenant, no transaction and a null outbox', () => {
    runWithContext({ requestId: 'r1' }, () => {
      const ctx = requireContext('test')
      expect(ctx.requestId).toBe('r1')
      expect(ctx.user).toBeNull()
      expect(ctx.tenantId).toBeNull()
      expect(ctx.tx).toBeNull()
      expect(ctx.outbox).toBeNull()
    })
  })

  it('survives awaits and timers', async () => {
    await runWithContext({ requestId: 'r2' }, async () => {
      await Bun.sleep(2)
      await Promise.resolve()
      expect(requireContext('test').requestId).toBe('r2')
    })
  })

  it('keeps concurrent runs isolated', async () => {
    const ids = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        runWithContext({ requestId: `c${i}` }, async () => {
          await Bun.sleep((i % 5) * 2)
          return requireContext('test').requestId
        }),
      ),
    )
    expect(ids).toEqual(Array.from({ length: 40 }, (_, i) => `c${i}`))
  })

  it('has no context outside a run', () => {
    expect(getContext()).toBeUndefined()
  })

  it('returns the callback result', () => {
    expect(runWithContext({ requestId: 'x' }, () => 42)).toBe(42)
  })
})

describe('requireContext', () => {
  it('throws a TemenosConfigError that names the feature and says what to do', () => {
    let error: unknown
    try {
      requireContext('transaction()')
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(TemenosConfigError)
    const message = (error as Error).message
    expect(message).toContain('transaction()')
    expect(message).toContain('outside a request')
  })
})

describe('user and tenant', () => {
  it('currentUser() is null outside a request and without a login', () => {
    expect(currentUser()).toBeNull()
    runWithContext({ requestId: 'u0' }, () => expect(currentUser()).toBeNull())
  })

  it('setUser() makes the user visible to code that has no request parameter', async () => {
    const service = { who: async () => currentUser()?.id ?? 'nobody' }
    const result = await runWithContext({ requestId: 'u1' }, async () => {
      setUser({ id: 'member-7' })
      await Bun.sleep(1)
      return service.who()
    })
    expect(result).toBe('member-7')
  })

  it('does not leak a user into a sibling run', async () => {
    const [a, b] = await Promise.all([
      runWithContext({ requestId: 'a' }, async () => {
        setUser({ id: 'A' })
        await Bun.sleep(3)
        return currentUser()?.id
      }),
      runWithContext({ requestId: 'b' }, async () => {
        await Bun.sleep(1)
        return currentUser()?.id
      }),
    ])
    expect(a).toBe('A')
    expect(b).toBeUndefined()
  })

  it('setTenant() sets the tenant id', () => {
    runWithContext({ requestId: 't' }, () => {
      setTenant('library-1')
      expect(requireContext('test').tenantId).toBe('library-1')
    })
  })

  it('setUser() outside a request throws the helpful error', () => {
    expect(() => setUser({ id: 'x' })).toThrow(TemenosConfigError)
  })
})

describe('withContextOverride', () => {
  it('overrides tx for the callback only and restores it afterwards', async () => {
    await runWithContext({ requestId: 'tx' }, async () => {
      const inner = await withContextOverride({ tx: 'tx-1' }, async () => {
        await Bun.sleep(1)
        return requireContext('test').tx
      })
      expect(inner).toBe('tx-1')
      expect(requireContext('test').tx).toBeNull()
    })
  })

  it('shares the user with the outer context, and a transaction scope has its own outbox', () => {
    runWithContext({ requestId: 'o' }, () => {
      setUser({ id: 'm' })
      expect(requireContext('test').outbox).toBeNull()
      const entry = { id: 'e1', name: 'x.y', payload: {}, requestId: 'o', userId: 'm' }
      const scope: (typeof entry)[] = []
      withContextOverride({ tx: 'tx', outbox: scope }, () => {
        const ctx = requireContext('test')
        expect(ctx.user?.id).toBe('m')
        ctx.outbox?.push(entry)
        // a nested override without its own outbox still sees the scope
        withContextOverride({ tx: 'inner' }, () =>
          expect(requireContext('test').outbox).toBe(scope),
        )
      })
      expect(scope).toEqual([entry])
      // the scope ended with the transaction: outside it there is none
      expect(requireContext('test').outbox).toBeNull()
    })
  })

  it('a user or tenant set inside is seen outside (and in nested scopes)', () => {
    runWithContext({ requestId: 'u' }, () => {
      withContextOverride({ tx: 'a' }, () =>
        withContextOverride({ tx: 'b' }, () => {
          setUser({ id: 'late-login' })
          setTenant('branch-2')
        }),
      )
      expect(currentUser()?.id).toBe('late-login')
      expect(requireContext('test').tenantId).toBe('branch-2')
    })
  })

  it('keeps the app and logger the request is bound to (regression: lost inside transactions)', async () => {
    const lines: string[] = []
    const app = createApp({ logger: { level: 'info', redact: ['libraryCard'] } }).get('/', () =>
      withContextOverride({ tx: 't' }, () => {
        logger.info('inside', { libraryCard: 'LC-1234' })
        return { bound: currentRegistry() !== undefined }
      }),
    )
    const write = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk))
      return true
    })
    try {
      const res = await app.handle(new Request('http://localhost/'))
      expect(await res.json()).toEqual({ bound: true })
    } finally {
      write.mockRestore()
    }
    // the app logger (with its redact rule) wrote it, not the fallback logger
    const line = lines.map((l) => JSON.parse(l)).find((l) => l.msg === 'inside')
    expect(line?.libraryCard).toBe('[REDACTED]')
  })

  it('throws the helpful error outside a request', () => {
    expect(() => withContextOverride({ tx: 'x' }, () => 1)).toThrow(TemenosConfigError)
  })
})

describe('request ids', () => {
  it('generates short, unique, url-safe ids', () => {
    const ids = new Set(Array.from({ length: 5000 }, () => generateRequestId()))
    expect(ids.size).toBe(5000)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{6,20}$/)
  })

  it('uses a valid incoming x-request-id', () => {
    expect(resolveRequestId('abc-123_DEF.x:9')).toBe('abc-123_DEF.x:9')
    // an id that names a saga step is kept only from another service of the system
    expect(resolveRequestId('saga:s-1:reserve-copy')).not.toContain('saga:')
    expect(resolveRequestId('order-1.saga:s-1:2')).not.toContain('saga:')
    expect(resolveRequestId('order-1.saga:s-1:2', true)).toBe('order-1.saga:s-1:2')
    expect(resolveRequestId('a-saga:of-books')).toBe('a-saga:of-books')
  })

  it('ignores missing, empty, oversized or unsafe incoming ids and generates one', () => {
    for (const bad of [
      null,
      undefined,
      '',
      'a'.repeat(129),
      'has space',
      'new\nline',
      '<script>',
    ]) {
      const id = resolveRequestId(bad)
      expect(id).toMatch(/^[a-z0-9]{6,20}$/)
    }
  })
})

describe('a context with fields replaced', () => {
  it('reads everything else live from the outer one, and writes the user through', () => {
    runWithContext({ requestId: 'r9', tenantId: 'north' }, () => {
      const outer = requireContext('test')
      withContextOverride({ tx: 'first' }, () => {
        const inner = requireContext('test')
        expect(inner).toMatchObject({
          requestId: 'r9',
          tenantId: 'north',
          tx: 'first',
          outbox: null,
        })
        outer.outbox = []
        expect(inner.outbox).toBe(outer.outbox)
        setUser({ id: 'ann' })
        setTenant('south')
        expect(currentUser()).toEqual({ id: 'ann' })
        expect(inner.tenantId).toBe('south')
      })
      expect(outer.user).toEqual({ id: 'ann' })
      expect(outer.tx).toBeNull()
    })
  })

  it('keeps what an outer override replaced, `null` included, and its own writes to itself', () => {
    runWithContext({ requestId: 'r10', tenantId: 'north' }, () => {
      withContextOverride({ tx: 'first', tenantId: 'south' }, () => {
        withContextOverride({ tx: null }, () => {
          const inner = requireContext('test')
          expect(inner.tx).toBeNull()
          expect(inner.tenantId).toBe('south')
          inner.tx = 'mine'
          expect(inner.tx).toBe('mine')
        })
        expect(requireContext('test').tx).toBe('first')
      })
    })
  })
})
