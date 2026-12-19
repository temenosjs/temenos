// Creates the books table with 10,000 rows and prints tokens for the load test.
import { sign } from '@temenosjs/jwt'
import { SQL } from 'bun'

const sql = new SQL(process.env.DATABASE_URL ?? 'postgres://temenos@127.0.0.1:15429/temenos_load')
await sql.unsafe(`drop table if exists books;
create table books (id serial primary key, title text not null, author text not null,
  isbn text not null unique, copies integer not null default 1,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
insert into books (title, author, isbn, copies)
  select 'Book ' || i, 'Author ' || (i % 500), 'isbn-' || i, 1 + i % 5 from generate_series(1, 10000) i;
create index on books (author); analyze books;`)
await sql.close()
const secret = process.env.JWT_SECRET ?? 'load-test-secret-load-test-secret-0123'
const token = await sign({ sub: 'member-1', role: 'member' }, { secret, expiresIn: '12h' })
console.log(token)
