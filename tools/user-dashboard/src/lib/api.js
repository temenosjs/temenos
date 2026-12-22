import { useCallback, useEffect, useState } from 'react'

export const PREFIX = document.body.dataset.prefix

export class Refused extends Error {
  constructor(status, body) {
    super(
      body?.message || (status === 429 ? 'Too many attempts. Wait a moment.' : `Error ${status}`),
    )
    this.status = status
    this.code = body?.code
    this.field = body?.details?.field
  }
}

export async function call(url, { method = 'GET', body, headers } = {}) {
  let response
  try {
    response = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { ...headers, ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  } catch {
    throw new Refused(0, { message: 'The server did not answer. Check your connection.' })
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 401 && url.startsWith(PREFIX)) dispatchEvent(new Event('signed-out'))
    throw new Refused(response.status, data)
  }
  return data
}

export const api = (path, options) =>
  call(`${PREFIX}/api${path}`, { ...options, headers: { 'x-dashboard': '1' } })
export const at = (...parts) => parts.map((p) => `/${encodeURIComponent(p)}`).join('')

/** Loads `path`, again when it changes or on `reload()`; the last answer stays while it does. */
export function useApi(path) {
  const [state, setState] = useState({ data: null, error: null, loading: true })
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (path === null) return
    let current = true
    setState((s) => ({ ...s, loading: true }))
    api(path).then(
      (data) => current && setState({ data, error: null, loading: false }),
      (error) => current && setState({ data: null, error, loading: false }),
    )
    return () => {
      current = false
    }
  }, [path, turn])
  return { ...state, reload: useCallback(() => setTurn((n) => n + 1), []) }
}

export const actionOn = (id) => (name, body) =>
  api(at('users', id, 'actions', name), { method: 'POST', body: body ?? {} })

export const PATCH = (id, body) => api(at('users', id), { method: 'PATCH', body })

export function save(blob, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
