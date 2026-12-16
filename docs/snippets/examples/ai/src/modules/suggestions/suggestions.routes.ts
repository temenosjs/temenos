// #region routes
// src/modules/suggestions/suggestions.routes.ts
import { routes, t } from 'temenos'
import { Suggestion, SuggestionError, SuggestionRequest } from './suggestions.schema'
import { suggestionsService } from './suggestions.service'

export const suggestionsRoutes = routes('/suggestions', {
  tag: 'Suggestions',
  errors: SuggestionError,
}).post('/', ({ body }) => suggestionsService.suggest(body.wish), {
  body: SuggestionRequest,
  response: t.Array(Suggestion),
  // every call costs money: 10 an hour for each member, counted by login, not by address
  rateLimit: { max: 10, per: '1h', by: 'user' },
  // room for the model and the SDK's retries; the default is 30s
  timeout: '90s',
  // asking twice is harmless, so there is no answer worth storing for a retry
  idempotent: false,
})
// #endregion routes
