import { afterAll, beforeAll, expect, it } from 'bun:test'
import { audit } from 'temenos'
import { testApp } from 'temenos/testing'
import { app, client, db, loans } from './audit'

const reachable = await client`select 1`.then(
  () => true,
  () => false,
)
const drop = () =>
  client`drop table if exists audit_log, guide_audit_books, guide_audit_members, guide_audit_loans`

beforeAll(async () => {
  if (!reachable) return
  await drop()
  await client`create table audit_log (id text primary key, action text not null, actor_id text,
    api_key_id text, target_type text, target_id text, changes jsonb, meta jsonb, request_id text,
    ip text, tenant_id text, created_at timestamptz not null)`
  await client`create table guide_audit_books (id serial primary key, title text not null, copies integer not null default 1)`
  await client`create table guide_audit_members (id serial primary key, name text not null, phone text)`
  await client`create table guide_audit_loans (id serial primary key, book_id integer not null, returned_at timestamptz)`
})
afterAll(async () => {
  if (reachable) await drop()
  await client.close()
})

it.skipIf(!reachable)('the audit log holds what the guide says', async () => {
  // #region test
  const t = testApp(app, { database: 'rollback' })
  await t.ready()
  const send = (method: string, path: string, body?: object) =>
    t.request(path, {
      method,
      user: { id: 'lib-1', role: 'admin' },
      ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    })

  const book = (await (await send('POST', '/books', { title: 'Emma' })).json()) as { id: number }
  await send('PATCH', `/books/${book.id}`, { title: 'Emma (2nd ed.)' })

  const { data } = await audit.list({ target: { type: 'guide_audit_books', id: book.id } })
  expect(data[0]).toMatchObject({
    action: 'guide_audit_books.updated',
    actorId: 'lib-1',
    changes: { title: { from: 'Emma', to: 'Emma (2nd ed.)' } },
  })
  // #endregion test

  const added = await send('POST', '/members', { name: 'Ann', phone: '+919876543210' })
  const member = (await added.json()) as { id: number }
  await send('PATCH', `/members/${member.id}`, { name: 'Anna' })
  await send('DELETE', `/members/${member.id}?reason=moved`)
  const res = await send('GET', `/audit?type=guide_audit_members&id=${member.id}`)
  const page = (await res.json()) as { data: Record<string, unknown>[]; nextCursor: null }
  expect(page.nextCursor).toBeNull()
  expect(page.data).toMatchObject([
    {
      action: 'guide_audit_members.deleted',
      meta: { reason: 'moved' },
      changes: { name: { from: 'Anna' }, phone: { from: '[REDACTED]' } },
    },
    { action: 'guide_audit_members.updated' },
    { action: 'guide_audit_members.created' },
  ])

  expect((await send('POST', '/loans/999/return')).status).toBe(404)
  await db.insert(loans).values({ id: 1, bookId: book.id })
  expect((await send('POST', '/loans/1/return')).status).toBe(201)
  expect((await audit.list({ action: 'loan.returned' })).data).toMatchObject([
    { target: { type: 'loan', id: '1' }, meta: { bookId: book.id }, actorId: 'lib-1' },
  ])

  expect((await t.request('/audit', { user: { id: 'm-1', role: 'member' } })).status).toBe(403)
  await t.queue.run('trim-audit-log')
  expect((await audit.list()).data).toHaveLength(6)
  await t.stop()
})
