# Task: build a library API

Use the Temenos JS AI kit (AGENTS.md and the skills in .agents/skills of the project you create; before the project
exists, read the kit in node_modules/temenos/ai) to build this. Do not ask questions; decide and say what you decided.

> Build a library API: members, books, loans. Members borrow up to 3 books for 14 days;
> late returns create a fine. Admins manage books; members see only their own loans.
> Email a reminder 2 days before the due date. Postgres, Better Auth, Resend.

## Where and how

- Temenos JS is installed in this folder from local packages (it is not on npm yet). Wherever a skill says
  `bunx temenos@latest`, run `bunx temenos` from this folder instead.
- Create the app in `apps/library-api` (`bunx temenos new apps/library-api ...`), then run `bun install` in this folder.
- Postgres is running; the connection string for the app's `.env` is in `DATABASE_URL.txt`. Do not use another database.
- Resend: put any placeholder value in `RESEND_API_KEY`; nothing is sent for real.
- The work is done when `bunx temenos doctor` is clean and `bun test` passes in the app, with tests you wrote for every rule.

## The API the acceptance tests call

Everything else (modules, tables, file layout, extra routes) is yours to design. Names below are fixed.

Roles: `admin` and `member`. Better Auth email and password sign-up creates a `member`; the `role` of a user is
`'admin'` or `'member'`. Every route needs a login. Ids are whatever your tables use (numbers or strings): the tests send back the ids the API gave them. Dates are ISO 8601 strings. Money is an integer
number of paise.

| Route | Who | Does |
|---|---|---|
| `GET /books` | any user | The standard page: `{ data: [{ id, title, author }], meta: { page, limit, total, totalPages } }` |
| `POST /books` `{ title, author }` | admin | Creates a book. `201` with `{ id, title, author }`. A member gets `403` |
| `POST /loans` `{ bookId }` | member | Borrows a book. `201` with `{ id, bookId, memberId, borrowedAt, dueAt, returnedAt }`; `dueAt` is `borrowedAt` plus 14 days, `returnedAt` is `null`. Unknown book: `404`. Missing `bookId`: `400` `VALIDATION_FAILED` |
| | | A member with 3 loans not yet returned gets `409` with code `LOAN_LIMIT_REACHED` |
| `GET /loans` | any user | A member gets only their own loans; an admin gets all. The standard page `{ data: [loan, ...], meta }` |
| `GET /loans/:id` | owner or admin | The loan. Another member gets `403` |
| `POST /loans/:id/return` `{ returnedAt? }` | owner or admin | Marks it returned: success (`200` or `201`) with the loan. `returnedAt` (ISO) is honoured only when an admin sends it, so a late return can be recorded; otherwise it is now. Returning twice: `409` with code `ALREADY_RETURNED` |
| `GET /fines` | any user | A member gets only their own fines; an admin gets all. The standard page, with `data: [{ id, loanId, memberId, amount }]` |

Rules:
- A return after `dueAt` creates one fine: 500 paise (INR 5) for every started day late (a return 3 days and 1 hour late is 4 days: 2000).
  A return on time creates none.
- When a loan is created, a background job named `send-due-reminder` is scheduled to run at `dueAt` minus 2 days. Running
  it emails the member (their sign-up email address) a reminder that names the book. The email goes through Temenos JS's
  `mail`, not a vendor SDK.
- The API reference is served at `/docs` and `/docs/json` and documents `/books`, `/loans` and `/fines`.
