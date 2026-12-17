// Test setup, not shown in the docs: a database per service with the tables that
// `tmn db migrate` would create, and the variables the services read.
import { generateKeyPairSync } from 'node:crypto'
import { exampleDatabase } from '../../test-database'

const OUTBOX = `
  drop table if exists outbox_events, inbox_messages, saga_runs;
  create table outbox_events (
    id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
    created_at timestamptz not null default now(), attempts integer not null default 0,
    next_attempt_at timestamptz not null default now(), locked_until timestamptz,
    delivered_at timestamptz, failed_at timestamptz, last_error text, done jsonb not null default '[]');
  create table inbox_messages (
    consumer text not null, id text not null, handled_at timestamptz not null default now(),
    primary key (consumer, id));
  create table saga_runs (
    id text primary key, name text not null, status text not null, version integer not null,
    wake_at timestamptz, data jsonb not null, created_at timestamptz not null default now(),
    updated_at timestamptz not null default now());`

export const urls = {
  catalog: await exampleDatabase(
    'examples_system_catalog',
    `${OUTBOX} drop table if exists books;
     create table books (id uuid primary key default gen_random_uuid(), title text not null,
       author text not null, copies integer not null, available integer not null);`,
  ),
  members: await exampleDatabase(
    'examples_system_members',
    `${OUTBOX} drop table if exists members, fines;
     create table members (id uuid primary key default gen_random_uuid(), name text not null,
       email text not null unique, password_hash text not null, role text not null default 'member');
     create table fines (id uuid primary key default gen_random_uuid(), member_id uuid not null,
       loan_id text not null unique, amount integer not null, paid_at timestamptz);`,
  ),
  loans: await exampleDatabase(
    'examples_system_loans',
    `${OUTBOX} drop table if exists loans, book_titles;
     create table loans (id uuid primary key default gen_random_uuid(), member_id uuid not null,
       book_id uuid not null, due_on date not null, returned_at timestamptz);
     create table book_titles (book_id text primary key, title text not null);`,
  ),
  notifications: await exampleDatabase(
    'examples_system_notifications',
    `${OUTBOX} drop table if exists contacts;
     create table contacts (member_id text primary key, name text not null, email text not null);`,
  ),
}

export const reachable = Object.values(urls).every((url) => url !== null)

const { privateKey } = generateKeyPairSync('ed25519')
const VARIABLES = {
  // the broker is replaced by an in-memory one in tests; the variable must still be set
  BROKER_DATABASE_URL: urls.catalog ?? 'postgres://unused',
  SERVICE_SECRET: 'one-long-random-secret-shared-by-the-whole-system',
  JWT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  // read by the gateway's jwt(); in tests `as(user)` logs in, so the key is never fetched
  MEMBERS_URL: 'http://localhost:3002',
}
const before = { ...process.env }

/**
 * Imports each service's app with its own DATABASE_URL (a service reads its env when imported),
 * then puts the environment back, so other test files in this process do not see these values.
 * testSystem() gives the services a SERVICE_SECRET of its own while it runs.
 */
export async function loadServices() {
  Object.assign(process.env, VARIABLES)
  const load = async <T>(name: keyof typeof urls | null, path: string): Promise<T> => {
    process.env.DATABASE_URL = (name && urls[name]) ?? 'postgres://unused'
    return (await import(path)) as T
  }
  try {
    return {
      gateway: await load<typeof import('../services/gateway/src/app')>(
        null,
        '../services/gateway/src/app',
      ),
      catalog: await load<typeof import('@library/catalog')>(
        'catalog',
        '../services/catalog/src/app',
      ),
      members: await load<typeof import('@library/members')>(
        'members',
        '../services/members/src/app',
      ),
      loans: await load<typeof import('@library/loans')>('loans', '../services/loans/src/app'),
      notifications: await load<typeof import('../services/notifications/src/app')>(
        'notifications',
        '../services/notifications/src/app',
      ),
    }
  } finally {
    for (const name of [...Object.keys(VARIABLES), 'DATABASE_URL']) {
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    }
  }
}
