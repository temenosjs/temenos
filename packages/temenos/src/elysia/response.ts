import { Elysia } from 'elysia'

/**
 * Response defaults of `createApp()` that Elysia does not provide itself:
 *  - a POST that did not choose a status answers `201`
 *  - a DELETE whose handler returned nothing answers `204`
 *
 * Date serialization and removal of fields that are not in the response schema are Elysia's own.
 *
 * This must be `mapResponse`: setting the status in `onAfterHandle` makes Elysia look for a `201`
 * response schema, find none and skip filtering, which would leak fields. By `mapResponse` the body
 * is already validated and filtered.
 */
export const responseDefaults = new Elysia({ name: 'temenos:response-defaults' }).mapResponse(
  { as: 'global' },
  ({ request, set, responseValue }) => {
    if (set.status !== undefined && set.status !== 200) return
    if (request.method === 'POST') set.status = 201
    else if (request.method === 'DELETE' && responseValue === undefined) set.status = 204
  },
)
