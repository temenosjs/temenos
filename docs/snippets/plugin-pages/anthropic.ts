// #region app
// src/app.ts
import { anthropic } from '@temenosjs/anthropic'
import { createApp } from 'temenos'
import { suggestionRoutes } from './modules/books/suggestions.routes'

export const app = createApp()
  .use(anthropic()) // ANTHROPIC_API_KEY
  .use(suggestionRoutes)
// #endregion app
