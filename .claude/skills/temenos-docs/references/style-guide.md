# Style guide

## Voice

- Plain, direct, friendly. Write to one developer: "you".
- Lead with what the reader can do, then how, then why.
- Short sentences. One idea per paragraph. Many readers are not native English speakers.
- No hype words ("blazing", "revolutionary", "simply", "just", "easy" — what's easy for us may
  not be for the reader).
- Prefer concrete over abstract: show the request and the response.

## Terminology (use exactly these words)

| Use | Not |
|---|---|
| Temenos JS (the framework, in prose) | Temenos, temenos, TemenosJS |
| module | feature module, domain |
| service | provider, injectable |
| routes file / `*.routes.ts` | controller |
| plugin | extension, add-on |
| contract | interface, port, adapter (for Mail, Sms, …) |
| provider (of a contract) | driver, adapter |
| route option | macro (except in "Elysia underneath") |
| error code | error key, error type |
| AI kit | AI files, prompts |

## Formatting

- Headings in sentence case. H1 = page title only.
- Code first, then a one-line explanation. Never more than ~25 lines in one code block; split
  into steps if longer.
- Show file names above code blocks (`// src/modules/books/books.service.ts`).
- Show the 4-file structure whenever a full module is shown.
- Tables for options, defaults, errors. Bullets for 3+ parallel items; prose otherwise.
- Callouts: **Note** (useful detail), **Warning** (data loss / security).
- Every page ends with "Related" links.

## Examples

- Use a consistent example domain across guides: a library app (books, members, loans) unless
  the feature needs something else (payments → orders).
- Realistic data: names, amounts in paise with `rupees()`, ISO dates.
- Never show insecure patterns, even "for brevity" (no disabled auth, no secrets in code).

## AI readability

- Each page should make sense on its own (agents read pages out of order).
- State defaults and constraints explicitly in text, not only in code.
- Mark the minimum Temenos JS version for features added after 1.0: `Since 1.2`.
