import { expect, it } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import type { AuthUser } from '../../src'
import { routes } from '../../src'
import { type SystemApp, type SystemClient, service } from '../../src/services'
import { defineWorkspace } from '../../src/workspace'
import type { App as CatalogApp } from '../fixtures/library-system/services/catalog/src/app'
import type { App as LoansApp } from '../fixtures/library-system/services/loans/src/app'

type IsAny<T> = 0 extends 1 & T ? true : false
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const ok = <T extends true>(_?: T) => {}

async function typedCalls() {
  const catalog = service<CatalogApp>('catalog')
  const { data, error } = await catalog.books({ id: 'b1' }).get()
  if (error) {
    if (error.status === 404) ok<Eq<typeof error.value.code, 'NOT_FOUND'>>()
    if (error.status === 410) ok<Eq<typeof error.value.code, 'WITHDRAWN'>>()
    return
  }
  ok<Eq<IsAny<typeof data>, false>>()
  ok<Eq<typeof data, { id: string; title: string; copies: number }>>()
  // internal routes are in the type: other services call them
  const reserved = await catalog.internal.books({ id: 'b1' }).reserve.post()
  if (reserved.data) ok<Eq<typeof reserved.data.reservedFor, string | null>>()
  // @ts-expect-error not a route of the catalog
  await catalog.members.get()
}

routes('/internal/x', { internal: true }).get('/', ({ user }) => {
  ok<Eq<typeof user, AuthUser | null>>()
  return 'ok'
})

const workspace = defineWorkspace({
  name: 'library-system',
  services: {
    catalog: { path: 'services/catalog', port: 3001 },
    loans: { path: 'services/loans', port: 3002 },
  },
})
ok<Eq<keyof typeof workspace.services, 'catalog' | 'loans'>>()

it('type-checks (see tsc)', () => {
  expect(typeof typedCalls).toBe('function')
})

// M3 (ADR-113): commands and alsoAs are typed from their schemas
import { command, createApp, defineSaga, event, handle, send, t } from '../../src'

const FineV1 = event('fines.fine-added', t.Object({ fineId: t.String(), memberId: t.String() }), {
  version: 1,
})
event('fines.fine-added', t.Object({ fineId: t.String(), borrowerId: t.String() }), {
  version: 2,
  alsoAs: {
    event: FineV1,
    map: (v2) => {
      ok<Eq<typeof v2, { fineId: string; borrowerId: string }>>()
      return { fineId: v2.fineId, memberId: v2.borrowerId }
    },
  },
})
event('fines.fine-added', t.Object({ fineId: t.String() }), {
  version: 3,
  // @ts-expect-error map must return v1's data
  alsoAs: { event: FineV1, map: (v3) => ({ fineId: v3.fineId }) },
})
const Charge = command('billing.charge', t.Object({ loanId: t.String() }), {
  owner: 'billing',
  version: 1,
})
function commandTypes() {
  send(Charge, { loanId: 'l-1' })
  // @ts-expect-error the data must match the command
  send(Charge, { loanId: 1 })
  // @ts-expect-error send takes a command, not an event
  send(FineV1, { fineId: 'f', memberId: 'm' })
  handle(Charge, (cmd) => ok<Eq<typeof cmd, { loanId: string }>>())
}
it('types commands and alsoAs', () => expect(typeof commandTypes).toBe('function'))

const Reserved = event('copies.copy-reserved', t.Object({ copyId: t.String() }), { version: 1 })
function sagaTypes() {
  const saga = defineSaga('borrow-book', {
    input: t.Object({ memberId: t.String(), bookId: t.String() }),
    timeout: '2m',
  })
    .step('check', {
      run: (input) => {
        ok<Eq<typeof input, { memberId: string; bookId: string }>>()
        return { standing: 'good' as const }
      },
      undo: (_input, result) => ok<Eq<typeof result, { standing: 'good' }>>(),
    })
    .step('reserve', {
      run: ({ bookId }) => send(Charge, { loanId: bookId }),
      waitFor: Reserved,
      undo: (_input, copy) => ok<Eq<typeof copy, { copyId: string } | undefined>>(),
    })
    .step('open', {
      run: async (_input, ctx) => {
        ok<Eq<typeof ctx.results.check.standing, 'good'>>()
        ok<Eq<typeof ctx.results.reserve.copyId, string>>()
        // @ts-expect-error a later step's result is not there yet
        ctx.results.open
        return 42
      },
      undo: (_input, loan) => ok<Eq<typeof loan, number>>(),
    })
  void saga.start({ memberId: 'm', bookId: 'b' })
  // @ts-expect-error the input must match the saga's schema
  void saga.start({ memberId: 1 })
  createApp().use(saga)
}
it('types saga steps and results', () => expect(typeof sagaTypes).toBe('function'))

async function systemClient() {
  type Library = SystemApp<{ catalog: CatalogApp; loans: LoansApp }>
  const api = treaty<Library>('http://localhost:3000')
  const client: SystemClient<{ catalog: CatalogApp; loans: LoansApp }> = api
  const { data } = await client.catalog.books({ id: 'b1' }).get()
  if (data) ok<Eq<typeof data, { id: string; title: string; copies: number }>>()
  const loan = await client.loans.loans.post({ bookId: 'b1' })
  if (loan.data) ok<Eq<typeof loan.data.title, string>>()
  // @ts-expect-error internal routes are not reachable from outside the system
  await client.catalog.internal.books({ id: 'b1' }).reserve.post()
  // @ts-expect-error nor the operational routes
  await client.catalog.health.get()
  // @ts-expect-error not a service of this system
  await client.members.get()
}

it('types a whole system behind the gateway', () => {
  expect(typeof systemClient).toBe('function')
})
