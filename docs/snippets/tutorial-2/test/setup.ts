// Test setup, not shown in the docs: the app's own database, and the variables it reads.
import { exampleDatabase } from '../../examples/test-database'

const url = await exampleDatabase(
  'examples_tutorial',
  `drop table if exists books; drop table if exists members;
   create table books (id serial primary key, title text not null, author text not null,
     available boolean not null default true);
   create table members (id serial primary key, email text not null unique,
     password_hash text not null, role text not null default 'member');`,
)

export const reachable = url !== null
if (url) process.env.DATABASE_URL = url
process.env.JWT_SECRET ??= 'test-secret-that-is-at-least-32-characters'
