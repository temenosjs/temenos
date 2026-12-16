// #region schema
// src/modules/suggestions/suggestions.schema.ts
import { errors, t } from 'temenos'

export const SuggestionRequest = t.Object({
  // what the member feels like reading, in their own words
  wish: t.String({ minLength: 3, maxLength: 500 }),
})

export const Suggestion = t.Object({
  bookId: t.Integer(),
  title: t.String(),
  author: t.String(),
  reason: t.String(),
})

export const SuggestionError = errors({
  SUGGESTIONS_UNAVAILABLE: [503, 'Suggestions are not available right now, try again later'],
})
// #endregion schema
