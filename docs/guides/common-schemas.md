# Validate common fields

`temenos/schemas` has ready-made schemas for the fields almost every API has. They clean the
value (trim, lowercase, normalize) and reject bad input with a `400` `VALIDATION_FAILED` that names the field.

## Quick start

```ts include=snippets/schemas/member.ts#input
```

Send `{ "email": " Ann@Example.com ", "phone": "098765 43210" }` and the handler receives
`{ "email": "ann@example.com", "phone": "+919876543210" }`.

## What is available

| Schema | Accepts | Handler receives |
|---|---|---|
| `Email()` | an email address, up to 254 characters | trimmed, lowercase string |
| `Phone({ country })` | a valid number for that country, or an international `+...` number | E.164 string (`+919876543210`) |
| `Url()` | an `http` or `https` address (never `javascript:`) | trimmed string |
| `Money()` | a whole number of paise, 0 or more | number |
| `IdParam` | a uuid in `:id` | `{ id }` |
| `Pagination` | `?page=` from 1 (default 1) and `?limit=` 1 to 100 (default 20) | `{ page, limit }` numbers |
| `DateRange` | `?from=` and `?to=`, `to` not before `from` | `{ from, to }` dates |
| `paginated(item)` | describes a list response `{ data, meta }` | |

`Email()` and `Phone()` are marked `pii`, so logs hide them. Pass `{ pii: false }` to turn that off.
Pass any normal schema option as well, for example `Money({ maximum: 100_000 })`.

Prefer these to the raw formats (`t.String({ format: 'email' })`, `format: 'uri'`): they trim, and
they are quick on any input. The raw formats are checked by regular expressions that are slow on
very long text, so Temenos JS refuses a value longer than any real one before it runs them:
8,192 characters for `uri`, `url`, `uri-reference`, `uri-template`, `json-pointer` and `regex`,
320 for `email`, 128 for `date-time`. Give free-text fields a `maxLength` of their own all the same.

```ts include=snippets/schemas/member.ts#routes
```

## Money

Amounts are whole paise, never fractions: `rupees(2.5)` is `250`, and `formatMoney(250)` shows
`₹2.50`. `formatMoney` takes `{ locale, currency }` for other currencies.

```ts include=snippets/schemas/member.ts#money
```

## Your own rules

`transform(schema, fn)` changes a validated value; `refine(schema, rules)` compares fields to each
other and reports every failed rule on its own field:

```ts
const LoanInput = refine(t.Object({ borrowedAt: t.Date(), dueAt: t.Date() }), [
  { path: 'dueAt', message: 'dueAt must be after borrowedAt', check: (v) => v.dueAt > v.borrowedAt },
])
```

## Defaults

| Behavior | Default | How to change |
|---|---|---|
| `Email()` and `Phone()` are `pii` | on | `{ pii: false }` |
| `Money()` minimum | 0 | `Money({ minimum: -1000 })` |
| `Phone()` without `country` | international numbers only | `Phone({ country: 'IN' })` |

## Common errors

| Message | Cause | Fix |
|---|---|---|
| `Expected string to match 'temenos-phone-IN' format` | The number is not valid for that country | Send a valid number, or check `country` |
| `Expected number to be a multiple of 1` | A `Money` field got a fraction | Send whole paise; use `rupees()` to convert |

## Related

- Environment variables (`t.CommaList`)
- Errors and the `fields` list of a validation error
