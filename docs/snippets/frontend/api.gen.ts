// Written by `tmn client` from the routes of the API. Do not edit it: `tmn dev` writes it again
// when a route changes, and `tmn client --check` fails in CI when it is out of date.
/* eslint-disable */
// biome-ignore-all lint: a written file

/** The answer to a request that did not pass the route's schemas: every failing field, by path. */
interface ValidationFailure {
  statusCode: 400
  error: string
  message: string
  code: 'VALIDATION_FAILED'
  requestId: string
  fields: { path: string; message: string }[]
}

/** Every route of the API, for `apiClient<Api>()` of `temenos/frontend`. */
export interface Api {
  '~Routes': {
    books: {
      get: {
        body: {}
        params: {}
        query: {}
        headers: {}
        response: {
          200: {
            id: string
            title: string
            addedAt: string
          }[]
          400: ValidationFailure
        }
      }
      ':id': {
        get: {
          body: {}
          params: {
            id: string
          }
          query: {}
          headers: {}
          response: {
            200: {
              id: string
              title: string
              addedAt: string
            }
            400: ValidationFailure
          }
        }
      }
    }
    loans: {
      post: {
        body: {
          bookId: string
        }
        params: {}
        query: {}
        headers: {}
        response: {
          200: {
            bookId: string
          }
          400: ValidationFailure
          409: {
            statusCode: number
            error: string
            message: string
            code: 'ALREADY_BORROWED'
            requestId: string
            details?: unknown
          }
        }
      }
    }
  }
}
