// The Prisma 8 adapter on real Postgres. Better Auth's own adapter suite needs vitest; what it checks
// and we do not repeat here was run once against this adapter (ADR-192).
import { afterAll, beforeEach, describe, expect, it, onTestFinished } from 'bun:test'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { prisma } from '@temenosjs/prisma'
import { betterAuth as createAuth } from 'better-auth'
import { admin, jwt, organization, twoFactor } from 'better-auth/plugins'
import { createApp, emit, event, on, runWithContext, t, transaction } from 'temenos'
import { prisma8 } from '../../../packages/temenos/test/helpers/prisma8'
import { type PrismaAuthClient, prismaAdapter } from '../src/prisma'
import { db, pool, reachable } from './fixtures/library8'

if (!reachable) console.warn('Prisma adapter tests skipped: run `docker compose up -d postgres`')
afterAll(async () => {
  await db.close()
  await pool.end()
})

const options = {
  secret: 'a-very-long-test-secret-value-0123456789',
  baseURL: 'http://localhost:3000',
  emailAndPassword: { enabled: true },
  rateLimit: { enabled: false, storage: 'database' as const },
}
const member = (name: string) => ({
  name,
  email: `${name.toLowerCase()}@example.com`,
  password: 'password1234',
})

describe.skipIf(!reachable)('prismaAdapter on Prisma 8', () => {
  const adapter = prismaAdapter(db)(options)
  const token = (id: string, value = 'v') =>
    adapter.create({
      model: 'verification',
      data: { id, identifier: 'reset:ann', value, expiresAt: new Date() },
      forceAllowId: true,
    })
  const count = (model: string) => adapter.count({ model })

  beforeEach(async () => {
    await pool.query('truncate "user", session, account, verification, rate_limit cascade')
  })

  it('gives a one-time token to one of many requests', async () => {
    await token('t1')
    const where = [{ field: 'identifier', value: 'reset:ann' }]
    const taken = await Promise.all(
      Array.from({ length: 10 }, () => adapter.consumeOne({ model: 'verification', where })),
    )
    expect(taken.filter(Boolean)).toHaveLength(1)
    expect(await count('verification')).toBe(0)
  })

  it('counts exactly when many requests count at once, and stops at the limit', async () => {
    await adapter.create({ model: 'rateLimit', data: { key: 'ip', count: 0, lastRequest: 1 } })
    const counted = await Promise.all(
      Array.from({ length: 20 }, () =>
        adapter.incrementOne<{ count: number }>({
          model: 'rateLimit',
          where: [
            { field: 'key', value: 'ip' },
            { field: 'count', operator: 'lt', value: 5 },
          ],
          increment: { count: 1 },
          set: { lastRequest: 2 },
        }),
      ),
    )
    expect(counted.flatMap((row) => row?.count ?? []).sort()).toEqual([1, 2, 3, 4, 5])
  })

  it('searches for % and _ as they are written', async () => {
    await token('t1', '50%_off')
    await token('t2', '50 is off')
    const find = async (operator: 'contains' | 'starts_with' | 'eq', value: string) => {
      const where = [{ field: 'value', operator, value, mode: 'insensitive' as const }]
      const rows = await adapter.findMany<{ id: string }>({ model: 'verification', where })
      return rows.map((row) => row.id)
    }
    expect(await find('contains', '%_OFF')).toEqual(['t1'])
    expect(await find('starts_with', '50_')).toEqual([])
    expect(await find('eq', '50 IS OFF')).toEqual(['t2'])
  })

  it('changes and deletes every row only when Better Auth asks for all of them', async () => {
    await token('t1')
    await token('t2')
    const all = { model: 'verification', where: [] }
    expect(await adapter.update({ ...all, update: { value: 'x' } })).toBeNull()
    expect(await adapter.updateMany({ ...all, update: { value: 'x' } })).toBe(2)
    expect(await adapter.deleteMany(all)).toBe(2)
  })

  it('names the model that the contract does not have', async () => {
    const auth = createAuth({
      ...options,
      database: prismaAdapter(db),
      user: { modelName: 'reader' },
    })
    await expect(auth.api.signUpEmail({ body: member('Ann') })).rejects.toThrow(
      'which is not in your Prisma contract',
    )
  })

  it('saves the user and the password together or not at all, also outside an app', async () => {
    const auth = createAuth({
      ...options,
      database: prismaAdapter(db),
      databaseHooks: {
        account: {
          create: {
            before: async () => {
              throw new Error('no password today')
            },
          },
        },
      },
    })
    await expect(auth.api.signUpEmail({ body: member('Ann') })).rejects.toThrow()
    expect(await count('user')).toBe(0)
  })

  it('signs in with the session and its user, also with joins turned on', async () => {
    const auth = createAuth({
      ...options,
      database: prismaAdapter(db),
      advanced: { database: { joins: true } },
    })
    const signedUp = await auth.api.signUpEmail({ body: member('Ann'), asResponse: true })
    const cookie = signedUp.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) })
    expect(session?.user.email).toBe('ann@example.com')
  })

  describe('in an app', () => {
    const joined = event('member.joined', t.Object({ email: t.String() }))
    const heard: string[] = []
    const seen: boolean[] = []
    let broken = false
    const auth = createAuth({
      ...options,
      database: prismaAdapter(db),
      databaseHooks: {
        user: {
          create: {
            before: async ({ email }) => {
              await emit(joined, { email })
            },
            after: async ({ id }) => {
              seen.push(Boolean(await db.orm.public.User.where((u) => u.id.eq(id)).first()))
            },
          },
        },
        account: {
          create: {
            before: async () => {
              if (broken) throw new Error('the card printer is offline')
            },
          },
        },
      },
    })
    const app = createApp()
      .use(prisma(db, { pool }))
      .use(on(joined, ({ email }) => void heard.push(email)))
    const signUp = (name: string) => auth.api.signUpEmail({ body: member(name) })

    it('delivers what a hook emits after the sign-up is saved, and not if it fails', async () => {
      await runWithContext(app, () => signUp('Ann'))
      broken = true
      await expect(runWithContext(app, () => signUp('Ben'))).rejects.toThrow()
      broken = false
      await Bun.sleep(50)
      expect(heard).toEqual(['ann@example.com'])
      expect(await count('user')).toBe(1)
    })

    it('joins transaction(): a sign-up inside one is undone with it', async () => {
      const signUpThenFail = () =>
        transaction(async () => {
          seen.length = 0
          await signUp('Cy')
          expect(seen).toEqual([true]) // the hook reads in the same transaction
          throw new Error('no more cards')
        })
      await expect(runWithContext(app, signUpThenFail)).rejects.toThrow('no more cards')
      expect(await count('user')).toBe(0)
    })
  })

  it('writes the models of the Better Auth plugins for its generate command', async () => {
    const wanted = {
      ...options,
      database: prismaAdapter(db),
      plugins: [admin(), organization({ teams: { enabled: true } }), twoFactor(), jwt()],
      advanced: { database: { generateId: 'uuid' as const } },
    }
    const context = await createAuth(wanted).$context
    const made = await context.adapter.createSchema?.(wanted, 'auth-models.prisma')
    expect(made).toMatchObject({ path: 'auth-models.prisma', overwrite: true })
    const { code = '' } = made ?? {}
    for (const model of ['User', 'Invitation', 'Team', 'TwoFactor', 'Jwks', 'RateLimit'])
      expect(code).toContain(`model ${model} {`)
    expect(code).toContain('  banExpires DateTime? @map("ban_expires")')

    // Prisma takes them as they are
    const folder = join(import.meta.dir, 'fixtures/prisma8/generated-models')
    await mkdir(folder, { recursive: true })
    onTestFinished(() => rm(folder, { recursive: true }))
    const [head] = (await Bun.file(join(folder, '../schema.prisma')).text()).split('// #region')
    await Bun.write(join(folder, 'schema.prisma'), `${head}${code}`)
    await Bun.write(
      join(folder, 'prisma.config.ts'),
      (await Bun.file(join(folder, '../prisma.config.ts')).text()).replace('./generated', '.'),
    )
    await prisma8(folder, ['contract', 'emit'])
  })

  it('takes the client of Prisma without a cast', () => {
    const client: PrismaAuthClient = db
    expect(client).toBe(db)
  })
})
