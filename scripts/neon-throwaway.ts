/**
 * A throwaway hosted Neon database for the hosted-databases workflow, so Neon runs there with no
 * secret. It uses Claimable Neon (https://neon.com/docs/reference/instagres): an anonymous project
 * that nobody owns and that Neon removes after 72 hours. The run deletes it when it ends.
 *
 *   bun scripts/neon-throwaway.ts create   prints the connection string; keeps what delete needs in
 *                                          .neon-throwaway.json (ignored by git)
 *   bun scripts/neon-throwaway.ts delete   deletes that project; a no-op without the file
 *
 * In GitHub Actions, create masks the connection string and writes TEST_NEON_URL to $GITHUB_ENV
 * instead of printing it.
 */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const ORIGIN = 'https://claimable.neon.tech'
const STATE = '.neon-throwaway.json'
const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer'

interface State {
  projectId: string
  assertion: string
}

async function call<T>(
  path: string,
  init: RequestInit & { token?: string; json?: unknown; form?: URLSearchParams } = {},
) {
  const headers = new Headers({ accept: 'application/json' })
  if (init.token) headers.set('authorization', `Bearer ${init.token}`)
  let body: string | undefined
  if (init.json !== undefined) {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(init.json)
  } else if (init.form) {
    headers.set('content-type', 'application/x-www-form-urlencoded')
    body = init.form.toString()
  }
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(new URL(path, ORIGIN), {
      method: init.method ?? 'GET',
      headers,
      body,
      signal: AbortSignal.timeout(60_000),
    })
    const text = await response.text()
    const payload = text.trim() ? JSON.parse(text) : undefined
    if (response.ok) return payload as T
    const error = payload?.error
    const retryable =
      typeof error?.retryable === 'boolean'
        ? error.retryable
        : response.status === 429 || response.status >= 500
    if (!retryable || attempt === 4) {
      throw new Error(
        `Claimable Neon ${init.method ?? 'GET'} ${path}: HTTP ${response.status} ${error?.code ?? ''} ${error?.message ?? ''}`.trim(),
      )
    }
    await Bun.sleep(2 ** attempt * 1000)
  }
}

const token = async (assertion: string) =>
  (
    await call<{ access_token: string }>('/v1/oauth2/token', {
      method: 'POST',
      form: new URLSearchParams({ grant_type: JWT_BEARER, assertion, resource: `${ORIGIN}/` }),
    })
  ).access_token

async function create() {
  const registered = await call<{
    identity_assertion: string
    project: { id: string; expires_at: string }
    capabilities: { capability: string; granted: boolean; message?: string }[]
  }>('/v1/agent/identity', {
    method: 'POST',
    json: { type: 'anonymous', capabilities: ['postgres'], source: 'temenos-hosted-db-ci' },
  })
  const postgres = registered.capabilities.find((c) => c.capability === 'postgres')
  if (!postgres?.granted)
    throw new Error(`Claimable Neon refused postgres: ${postgres?.message ?? 'no decision'}`)
  const state: State = {
    projectId: registered.project.id,
    assertion: registered.identity_assertion,
  }
  writeFileSync(STATE, JSON.stringify(state))

  const credentials = await call<{ database_url: string }>(
    `/v1/projects/${encodeURIComponent(state.projectId)}/credentials`,
    {
      token: await token(state.assertion),
    },
  )
  const url = credentials.database_url
  console.error(
    `throwaway Neon project ${state.projectId}, expires ${registered.project.expires_at}`,
  )
  if (process.env.GITHUB_ENV) {
    console.log(`::add-mask::${url}`)
    appendFileSync(process.env.GITHUB_ENV, `TEST_NEON_URL=${url}\n`)
  } else {
    console.log(url)
  }
}

async function remove() {
  if (!existsSync(STATE)) return
  const state = JSON.parse(readFileSync(STATE, 'utf8')) as State
  await call(`/v1/projects/${encodeURIComponent(state.projectId)}`, {
    method: 'DELETE',
    token: await token(state.assertion),
  })
  rmSync(STATE)
  console.error(`deleted throwaway Neon project ${state.projectId}`)
}

const command = process.argv[2]
if (command === 'create') await create()
else if (command === 'delete') await remove()
else {
  console.error('usage: bun scripts/neon-throwaway.ts create|delete')
  process.exit(2)
}
