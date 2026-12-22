import { useCallback, useEffect, useRef, useState } from 'react'
import { call, PREFIX } from '../../../user-dashboard/src/lib/api'

const EVERY = 10_000

export const load = (path) => call(`${PREFIX}/api${path}`)
export const send = (path, body) =>
  call(`${PREFIX}/api${path}`, { method: 'POST', body, headers: { 'x-jobs-dashboard': '1' } })

/** Everything on the screen loads again. */
export const refresh = () => dispatchEvent(new Event('jobs-refresh'))

/** Someone is choosing, reading a dialog or about to press a button: rows must not move now. */
const busy = () =>
  document.hidden ||
  document.querySelector(
    '[role="dialog"], [role="menu"], [role="listbox"], .chosen-bar, td.do:hover',
  ) !== null ||
  getSelection().toString() !== ''

let live = true
export const isLive = () => live
export const setLive = (on) => {
  live = on
}

/** Refreshes every ten seconds while the page is looked at and nobody is in the middle of something. */
export function keepLive() {
  const timer = setInterval(() => live && !busy() && refresh(), EVERY)
  // back on this tab: what is on it may be old
  const back = () => live && !busy() && refresh()
  document.addEventListener('visibilitychange', back)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', back)
  }
}

/**
 * Loads `path`, and again on every refresh, but not sooner than `rest` ms after the last time. An
 * answer that fails leaves the last good one in place.
 */
export function useLive(path, rest = 0) {
  const [state, setState] = useState({ path: null, data: null, error: null, loading: true })
  const [turn, setTurn] = useState(0)
  const reload = useCallback(() => setTurn((n) => n + 1), [])
  const last = useRef(0)
  useEffect(() => {
    const again = () => Date.now() - last.current >= rest && reload()
    addEventListener('jobs-refresh', again)
    return () => removeEventListener('jobs-refresh', again)
  }, [rest])
  useEffect(() => {
    if (path === null) return
    let current = true
    last.current = Date.now()
    setState((s) => (s.path === path ? s : { ...s, loading: true }))
    load(path).then(
      (data) => current && setState({ path, data, error: null, loading: false }),
      (error) =>
        current &&
        setState((s) => ({ path, data: s.path === path ? s.data : null, error, loading: false })),
    )
    return () => {
      current = false
    }
  }, [path, turn])
  return { ...state, reload }
}
