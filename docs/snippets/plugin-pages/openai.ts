// #region app
// src/app.ts
import { openai } from '@temenosjs/openai'
import { createApp } from 'temenos'
import { suggestionRoutes } from './modules/books/suggestions.routes'

export const app = createApp()
  .use(openai()) // OPENAI_API_KEY
  .use(suggestionRoutes)
// #endregion app
