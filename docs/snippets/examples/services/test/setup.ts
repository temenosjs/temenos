// Test setup, not shown in the docs: a database per service, and the variables they read.
import { BOOKS, exampleDatabase } from '../../test-database'

export const SECRETS = {
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
  SERVICE_SECRET: 'one-long-random-secret-shared-by-the-system',
}

export const catalogDb = await exampleDatabase(
  'examples_catalog',
  `drop table if exists books; ${BOOKS}
   insert into books (id, title, author, isbn, copies) values
     (1, 'Malgudi Days', 'R. K. Narayan', '9780143039655', 1),
     (2, 'The Guide', 'R. K. Narayan', '9780143039648', 2);`,
)

export const loansDb = await exampleDatabase(
  'examples_loans',
  `drop table if exists loans;
   create table loans (
     id serial primary key, book_id integer not null, member_id text not null,
     due_on date not null, returned_at timestamptz,
     created_at timestamptz not null default now(), updated_at timestamptz not null default now());`,
)

export const reachable = catalogDb !== null && loansDb !== null
Object.assign(process.env, SECRETS)
