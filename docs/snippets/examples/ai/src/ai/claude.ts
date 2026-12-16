// #region client
// src/ai/claude.ts: one client for the app, like the database client
import Anthropic from '@anthropic-ai/sdk'
import { env } from '../config/env'

export const claude = new Anthropic({
  apiKey: env.ANTHROPIC_API_KEY,
  timeout: 30_000, // milliseconds, per try
  maxRetries: 2, // the SDK retries 429, 5xx and dropped connections itself
})

export const MODEL = 'claude-opus-5-5'
// #endregion client
