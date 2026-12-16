// Test setup, not shown in the docs: the app's own database, and the variables it reads.
import { BOOKS, exampleDatabase, LOANS } from '../../test-database'

const url = await exampleDatabase(
  'examples_plugins',
  `drop table if exists fines; drop table if exists loans; drop table if exists books;
   drop table if exists outbox_events;
   ${BOOKS} ${LOANS}
   create table fines (
     id serial primary key, loan_id integer not null unique references loans(id),
     member_id text not null, amount integer not null, paid_at timestamptz,
     created_at timestamptz not null default now(), updated_at timestamptz not null default now());
   create table outbox_events (
     id text primary key, name text not null, payload jsonb not null, request_id text, user_id text,
     created_at timestamptz not null default now(), attempts integer not null default 0,
     next_attempt_at timestamptz not null default now(), locked_until timestamptz,
     delivered_at timestamptz, failed_at timestamptz, last_error text,
     done jsonb not null default '[]'::jsonb);`,
)

export const reachable = url !== null
if (url) process.env.DATABASE_URL = url
Object.assign(process.env, {
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
  MAIL_FROM: 'Library <library@example.com>',
  APP_URL: 'https://library.example.com',
  RESEND_API_KEY: 're_test_key',
  STRIPE_SECRET_KEY: 'sk_test_key',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
})
