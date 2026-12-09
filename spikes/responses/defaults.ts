import { Elysia } from 'elysia'

/**
 * Response defaults Elysia does not provide natively:
 *  - POST → 201 when the handler did not choose a status
 *  - DELETE returning undefined → 204
 *
 * Must be `mapResponse`: changing the status to 201 in `onAfterHandle` makes Elysia look for a
 * `201` response schema, find none and skip validation and field filtering (data leak).
 * In `mapResponse` the body is already validated and filtered; returning nothing keeps it.
 */
export const responseDefaults = new Elysia({ name: 'response-defaults' }).mapResponse(
  { as: 'global' },
  ({ request, set, responseValue }) => {
    if (set.status !== undefined && set.status !== 200) return
    if (request.method === 'POST') set.status = 201
    else if (request.method === 'DELETE' && responseValue === undefined) set.status = 204
  },
)
