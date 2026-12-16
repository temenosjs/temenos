// MICROSERVICES §18 M3: tmn contracts check | update | graph, and the commands check of
// tmn doctor --system. The system is written by hand: these commands read source, never run it.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { t } from '../src'
import { compareSchemas } from '../src/cli/contracts'
import { GENERATED, linkToRepo, read, tmn } from './helpers/scaffold'

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON
type Json = any
const json = async (cwd: string, ...args: string[]) =>
  JSON.parse((await tmn([...args, '--json'], { cwd })).out) as Json

let system: string
const put = async (path: string, content: string) => {
  await mkdir(dirname(join(system, path)), { recursive: true })
  await writeFile(join(system, path), content)
}

const V1 = `export const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), memberId: t.String() }),
  { version: 1 },
)`
const COMMAND = `export const ChargeLateFine = command(
  'billing.charge-late-fine',
  t.Object({ memberId: t.String(), loanId: t.String(), amount: t.Integer() }),
  { owner: 'billing', version: 1 },
)`
const contracts = (...parts: string[]) =>
  put(
    'packages/contracts/src/index.ts',
    `import { command, event, t } from 'temenos'\n\n${parts.join('\n\n')}\n`,
  )

beforeAll(async () => {
  await mkdir(GENERATED, { recursive: true })
  await rm(join(GENERATED, 'lib-contracts'), { recursive: true, force: true })
  expect((await json(GENERATED, 'new', 'system', 'lib-contracts', '--no-git')).ok).toBe(true)
  system = join(GENERATED, 'lib-contracts')
  await put('packages/contracts/tsconfig.json', '{ "compilerOptions": {} }')
  await linkToRepo(join(system, 'packages/contracts'))
  // three services, by hand: only their source is read
  await put(
    'temenos.workspace.ts',
    `import { defineWorkspace } from 'temenos/workspace'
export default defineWorkspace({
  name: 'lib-contracts',
  services: {
    loans: { path: 'services/loans', port: 3001 },
    billing: { path: 'services/billing', port: 3002 },
    notifications: { path: 'services/notifications', port: 3003 },
  },
})
`,
  )
  await put(
    'services/loans/src/modules/loans/loans.service.ts',
    `import { emit, send } from 'temenos'
import { ChargeLateFine, LoanOpened } from '@lib-contracts/contracts'
export function open() {
  emit(LoanOpened, { loanId: 'l-1', memberId: 'm-1' })
}
export function late() {
  send(ChargeLateFine, { memberId: 'm-1', loanId: 'l-1', amount: 50 })
}
`,
  )
  await put(
    'services/billing/src/modules/fines/fines.service.ts',
    `import { handle } from 'temenos'
import { ChargeLateFine } from '@lib-contracts/contracts'
export const fineCommands = handle(ChargeLateFine, async function chargeLateFine() {})
`,
  )
  await put(
    'services/notifications/src/modules/notices/notices.service.ts',
    `import { on } from 'temenos'
import { LoanOpened as Opened } from '@lib-contracts/contracts'
export const notices = on(Opened, async function sendLoanNotice() {})
`,
  )
  await contracts(V1, COMMAND)
}, 60_000)
afterAll(async () => {
  await rm(join(GENERATED, 'lib-contracts'), { recursive: true, force: true })
})

describe('tmn new system: the contracts package', () => {
  it('starts with an empty snapshot and a check script', async () => {
    expect(JSON.parse(await read(system, 'packages/contracts/contracts.json'))).toEqual({
      contracts: {},
    })
    expect(JSON.parse(await read(system, 'package.json')).scripts.contracts).toBe(
      'tmn contracts check',
    )
  })
})

describe('tmn contracts', () => {
  it('check: new contracts are compatible changes; update records them', async () => {
    const checked = await json(system, 'contracts', 'check')
    expect(checked.ok).toBe(true)
    expect(checked.data.breaking).toEqual([])
    expect(checked.data.compatible.map((c: Json) => c.contract).sort()).toEqual([
      'command billing.charge-late-fine v1',
      'event loans.loan-opened v1',
    ])
    const updated = await json(system, 'contracts', 'update')
    expect(updated.ok).toBe(true)
    const snapshot = JSON.parse(await read(system, 'packages/contracts/contracts.json'))
    expect(snapshot.contracts['command billing.charge-late-fine v1']).toMatchObject({
      kind: 'command',
      owner: 'billing',
      version: 1,
    })
    expect((await json(system, 'contracts', 'check')).data.compatible).toEqual([])
  })

  it('check fails on a breaking change, and update refuses it without --accept-breaking', async () => {
    await contracts(
      `export const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.Number(), dueAt: t.String() }),
  { version: 1 },
)`,
      COMMAND,
    )
    try {
      const r = await tmn(['contracts', 'check'], { cwd: system })
      expect(r.code).toBe(1)
      expect(r.err).toContain('CONTRACTS_BREAKING')
      const answer = await json(system, 'contracts', 'check')
      expect(answer.error.code).toBe('CONTRACTS_BREAKING')
      expect(answer.error.details.breaking.map((c: Json) => c.message)).toEqual([
        'field loanId changed type: string → number',
        'field memberId was removed (or renamed)',
        'required field dueAt was added',
      ])
      expect((await json(system, 'contracts', 'update')).error.code).toBe('CONTRACTS_BREAKING')
    } finally {
      await contracts(V1, COMMAND)
    }
  })

  it('a v2 next to v1, published as both with alsoAs, is not a break', async () => {
    await contracts(
      V1.replace('LoanOpened =', 'LoanOpenedV1 ='),
      `export const LoanOpened = event(
  'loans.loan-opened',
  t.Object({ loanId: t.String(), borrowerId: t.String() }),
  { version: 2, alsoAs: { event: LoanOpenedV1, map: (p) => ({ loanId: p.loanId, memberId: p.borrowerId }) } },
)`,
      COMMAND,
    )
    try {
      const r = await json(system, 'contracts', 'check')
      expect(r.ok).toBe(true)
      expect(r.data.compatible).toEqual([
        { contract: 'event loans.loan-opened v2', message: 'was added' },
      ])
      // removing v1 later is the break, once every consumer moved
      await contracts(
        `export const LoanOpened = event('loans.loan-opened', t.Object({ loanId: t.String() }), { version: 2 })`,
        COMMAND,
      )
      expect((await json(system, 'contracts', 'check')).error.details.breaking).toEqual([
        {
          contract: 'event loans.loan-opened v1',
          message: 'was removed: services still on it stop receiving it',
        },
      ])
    } finally {
      await contracts(V1, COMMAND)
    }
  })

  it('refuses a package with two contracts of one name and version', async () => {
    await contracts(V1, V1.replace('LoanOpened =', 'Again ='), COMMAND)
    try {
      expect((await json(system, 'contracts', 'check')).error.code).toBe('CONTRACTS_INVALID')
    } finally {
      await contracts(V1, COMMAND)
    }
  })

  it('graph: who publishes and who consumes each contract (aliases followed)', async () => {
    const r = await json(system, 'contracts', 'graph')
    expect(r.data.contracts).toEqual([
      {
        kind: 'command',
        name: 'billing.charge-late-fine',
        version: 1,
        owner: 'billing',
        publishers: ['loans'],
        consumers: ['billing'],
      },
      {
        kind: 'event',
        name: 'loans.loan-opened',
        version: 1,
        owner: null,
        publishers: ['loans'],
        consumers: ['notifications'],
      },
    ])
    const text = await tmn(['contracts', 'graph'], { cwd: system })
    expect(text.out).toContain('loans → notifications')
  })
})

describe('tmn contracts permissions', () => {
  it('gives each service a NATS user that may publish only what its code emits or sends', async () => {
    const r = await json(system, 'contracts', 'permissions', '--out', 'infra/nats/auth.conf')
    expect(r.data.services).toEqual({
      billing: { publishes: [], passwordVariable: 'NATS_PASSWORD_BILLING' },
      loans: {
        publishes: ['billing.charge-late-fine.v1', 'loans.loan-opened.v1'],
        passwordVariable: 'NATS_PASSWORD_LOANS',
      },
      notifications: { publishes: [], passwordVariable: 'NATS_PASSWORD_NOTIFICATIONS' },
    })
    const config = await readFile(join(system, 'infra/nats/auth.conf'), 'utf8')
    expect(config).toContain('user: "loans"')
    expect(config).toContain('password: $NATS_PASSWORD_LOANS')
    expect(config).toContain('"events.loans.loan-opened.v1", "events.loans.loan-opened.v1.*"')
    expect(config).toContain('"retry.billing.>", "dlq.billing.>"')
  })
})

describe('tmn doctor --system: commands', () => {
  it('passes with one handler in the owner, and fails on a second one elsewhere', async () => {
    const ok = await json(system, 'doctor', '--system')
    const byId = (checks: Json[]) => Object.fromEntries(checks.map((c: Json) => [c.id, c]))
    const checks = byId(ok.ok ? ok.data.checks : ok.error.details.checks)
    expect(checks.commands.status).toBe('ok')
    expect(checks.contracts.status).toBe('ok')
    const extra = 'services/notifications/src/modules/notices/fines.ts'
    await put(
      extra,
      `import { handle } from 'temenos'
import { ChargeLateFine } from '@lib-contracts/contracts'
export const also = handle(ChargeLateFine, async () => {})
`,
    )
    try {
      const r = await json(system, 'doctor', '--system')
      expect(r.error.code).toBe('DOCTOR_FAILED')
      const failed = byId(r.error.details.checks)
      expect(failed.commands.status).toBe('error')
      expect(failed.commands.message).toContain('handled 2 times')
      expect(failed.commands.message).toContain(
        'handled in notifications, but its owner is billing',
      )
    } finally {
      await rm(join(system, extra))
    }
  })
})

describe('compareSchemas', () => {
  const schema = (s: unknown) => JSON.parse(JSON.stringify(s))
  it('allows an optional field and a new description; flags required and nested changes', () => {
    const before = schema(t.Object({ loanId: t.String(), copy: t.Object({ shelf: t.String() }) }))
    const after = schema(
      t.Object({
        loanId: t.String({ description: 'the loan' }),
        copy: t.Object({ shelf: t.Boolean() }),
        note: t.Optional(t.String()),
      }),
    )
    const result = compareSchemas(before, after)
    expect(result.compatible.map((c) => c.message)).toEqual(['optional field note was added'])
    expect(result.breaking.map((c) => c.message)).toEqual([
      'field copy.shelf changed type: string → boolean',
    ])
    const looser = schema(t.Object({ loanId: t.Optional(t.String()), copy: t.Any() }))
    expect(compareSchemas(before, looser).breaking.map((c) => c.message)).toContain(
      'field loanId is no longer required: consumers rely on it',
    )
  })
})
