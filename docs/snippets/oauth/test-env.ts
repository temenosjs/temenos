import { afterAll } from 'bun:test'

// The plugin reads its variables when the app is made, so the test imports this file before the app.
const names = [
  'SESSION_SECRET',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
]
const before = names.map((name) => process.env[name])
for (const name of names) process.env[name] = `${name}-0123456789-0123456789-0123456789`

// put back, for the test files that run after this one
afterAll(() => {
  names.forEach((name, i) => {
    if (before[i] === undefined) delete process.env[name]
    else process.env[name] = before[i]
  })
})
