// The dashboard's page. Plain modules: no build step, nothing loaded from another origin.
import htm from 'htm'
import { h, render } from 'preact'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'

const html = htm.bind(h)
const PREFIX = document.body.dataset.prefix

// --- talking to the server

class Refused extends Error {
  constructor(status, body) {
    super(
      body?.message || (status === 429 ? 'Too many attempts. Wait a moment.' : `Error ${status}`),
    )
    this.status = status
    this.code = body?.code
    this.field = body?.details?.field
  }
}

async function call(url, { method = 'GET', body, headers } = {}) {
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

const api = (path, options) =>
  call(`${PREFIX}/api${path}`, { ...options, headers: { 'x-dashboard': '1' } })
const at = (...parts) => parts.map((p) => `/${encodeURIComponent(p)}`).join('')

/** Loads `path`, again when it changes or on `reload()`; the last answer stays while it does. */
function useApi(path) {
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

// --- where we are: the address after `#`

const readRoute = () => {
  const [path, search] = (location.hash.slice(1) || '/').split('?')
  return {
    parts: path.split('/').filter(Boolean).map(decodeURIComponent),
    query: new URLSearchParams(search),
  }
}
const go = (path, query) => {
  const text = query ? new URLSearchParams(query).toString() : ''
  location.hash = text ? `${path}?${text}` : path
}

function useRoute() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const changed = () => {
      setRoute(readRoute())
      scrollTo(0, 0)
    }
    addEventListener('hashchange', changed)
    return () => removeEventListener('hashchange', changed)
  }, [])
  return route
}

// --- words and numbers

const count = (n) => new Intl.NumberFormat().format(n)
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`
const fullDate = (value) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const shortDate = (value) => new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' })
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
const UNITS = [
  ['year', 31536e3],
  ['month', 2592e3],
  ['week', 604800],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
]
function ago(value) {
  const seconds = (new Date(value).getTime() - Date.now()) / 1000
  for (const [unit, size] of UNITS)
    if (Math.abs(seconds) >= size) return relative.format(Math.trunc(seconds / size), unit)
  return 'just now'
}
const When = ({ value }) =>
  value
    ? html`<time dateTime=${String(value)} title=${fullDate(value)}>${ago(value)}</time>`
    : html`<span class="muted">Never</span>`

function device(agent) {
  if (!agent) return { name: 'Unknown device', mobile: false }
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /OPR\//.test(agent)
      ? 'Opera'
      : /Firefox\/|FxiOS/.test(agent)
        ? 'Firefox'
        : /Chrome\/|CriOS/.test(agent)
          ? 'Chrome'
          : /Safari\//.test(agent)
            ? 'Safari'
            : null
  const system = /iPhone/.test(agent)
    ? 'iPhone'
    : /iPad/.test(agent)
      ? 'iPad'
      : /Android/.test(agent)
        ? 'Android'
        : /Mac OS X/.test(agent)
          ? 'macOS'
          : /Windows/.test(agent)
            ? 'Windows'
            : /CrOS/.test(agent)
              ? 'ChromeOS'
              : /Linux/.test(agent)
                ? 'Linux'
                : null
  const mobile = /iPhone|iPad|Android/.test(agent)
  if (browser && system) return { name: `${browser} on ${system}`, mobile }
  return { name: browser || system || agent.slice(0, 40), mobile }
}

const rolesOf = (user) =>
  user.role
    ? String(user.role)
        .split(',')
        .map((r) => r.trim())
    : []

// --- small pieces

// Lucide (ISC licence)
const ICONS = {
  overview: 'M3 3v16a2 2 0 0 0 2 2h16M7 16v-3M12 16V8M17 16v-6',
  users:
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  building: 'M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18ZM2 22h20M10 6h4M10 10h4M10 14h4M10 18h4',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4',
  search: 'm21 21-4.3-4.3M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4',
  moon: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9',
  out: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  more: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2M19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2M5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2',
  down: 'm6 9 6 6 6-6',
  left: 'm15 18-6-6 6-6',
  right: 'm9 18 6-6-6-6',
  plus: 'M5 12h14M12 5v14',
  x: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  copy: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2',
  laptop: 'M4 16V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10M2 20h20l-2-4H4Z',
  phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2M12 18h.01',
  key: 'm21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3M7.5 21a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  shield:
    'M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.500 20.500 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.500-1.200 6.200-2.700a1.200 1.200 0 0 1 1.500 0C14.500 3.800 17 5 19 5a1 1 0 0 1 1 1Z',
}
const Icon = ({ name }) =>
  html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d=${ICONS[name]} /></svg>`

/** Initials on a colour that follows the id. No picture is loaded: its address is the user's to choose. */
function Avatar({ user, size = '' }) {
  const text = String(user.name || user.email || '?').trim()
  const words = text.split(/[\s@._-]+/).filter(Boolean)
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : text.slice(0, 2)).toUpperCase()
  let hash = 0
  for (const c of String(user.id ?? user.email ?? text)) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  return html`<span class=${`avatar tone-${hash % 8} ${size}`} aria-hidden="true">${initials}</span>`
}

const Tag = ({ tone = '', children }) => html`<span class=${`tag ${tone}`}>${children}</span>`

function Status({ user }) {
  if (user.banned) return html`<${Tag} tone="bad">Banned<//>`
  if (user.emailVerified === false) return html`<${Tag} tone="warn">Email not verified<//>`
  return html`<${Tag} tone="ok">Active<//>`
}

function Copy({ text, label }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    } catch {
      toast('Copying is not allowed here. Select the text instead.', true)
    }
  }
  return html`<button type="button" class="copy" onClick=${copy} title=${`Copy ${label}`} aria-label=${`Copy ${label}`}>
    <span class="mono">${text}</span><${Icon} name=${done ? 'check' : 'copy'} />
  </button>`
}

const Empty = ({ title, children }) =>
  html`<div class="empty"><h3>${title}</h3>${children && html`<p>${children}</p>`}</div>`

const Failed = ({ error, retry }) =>
  html`<div class="empty" role="alert"><h3>This did not load</h3><p>${error.message}</p>
    ${retry && html`<button type="button" onClick=${retry}>Try again</button>`}</div>`

const Skeleton = ({ rows = 6 }) =>
  html`<div class="skeleton" aria-label="Loading">${Array.from({ length: rows }, (_, i) => html`<i key=${i} />`)}</div>`

let showToast = () => undefined
const toast = (text, bad = false) => showToast({ text, bad, id: Math.random() })

function Toasts() {
  const [items, setItems] = useState([])
  useEffect(() => {
    showToast = (item) => {
      setItems((all) => [...all.slice(-2), item])
      setTimeout(
        () => setItems((all) => all.filter((i) => i.id !== item.id)),
        item.bad ? 7000 : 3500,
      )
    }
  }, [])
  return html`<div class="toasts" role="status">${items.map(
    (i) => html`<div key=${i.id} class=${i.bad ? 'toast bad' : 'toast'}>
      ${!i.bad && html`<${Icon} name="check" />`}<span>${i.text}</span></div>`,
  )}</div>`
}

function Dialog({ title, onClose, children, wide }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return html`<dialog ref=${ref} class=${wide ? 'wide' : ''} aria-label=${title}
    onCancel=${(e) => {
      e.preventDefault()
      onClose()
    }}
    onMouseDown=${(e) => e.target === ref.current && onClose()}>
    <div class="dialog-body">${title && html`<h2>${title}</h2>`}${children}</div>
  </dialog>`
}

/** A dialog with a form that sends: the error stays in it, success closes it. */
function FormDialog({ title, submit, danger, onSubmit, onClose, children, ready = true, wide }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const send = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSubmit()
      onClose()
    } catch (e) {
      setError(e)
      setBusy(false)
    }
  }
  return html`<${Dialog} title=${title} onClose=${onClose} wide=${wide}>
    <form onSubmit=${send}>
      <div class="fields">${children}</div>
      ${error && html`<p class="problem" role="alert">${error.message}</p>`}
      <footer><button type="button" onClick=${onClose}>Cancel</button>
        <button type="submit" class=${danger ? 'danger solid' : 'primary'} disabled=${busy || !ready}>${submit}</button></footer>
    </form>
  <//>`
}

function Menu({ label, icon, children, align = 'end' }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const items = () => [
      ...ref.current.querySelectorAll('.menu button:not(:disabled), .menu input'),
    ]
    items()[0]?.focus()
    const away = (e) => !ref.current.contains(e.target) && setOpen(false)
    const keys = (e) => {
      if (e.key === 'Escape') {
        setOpen(false)
        ref.current.querySelector('button')?.focus()
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const all = items()
      const next = all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)
      all[(next + all.length) % all.length]?.focus()
    }
    addEventListener('mousedown', away)
    addEventListener('keydown', keys)
    return () => {
      removeEventListener('mousedown', away)
      removeEventListener('keydown', keys)
    }
  }, [open])
  return html`<div class="menu-box" ref=${ref}>
    <button type="button" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      ${icon && html`<${Icon} name=${icon} />`}${label}<${Icon} name="down" /></button>
    ${open && html`<div class=${`menu ${align}`} onClick=${(e) => e.target.closest('button') && setOpen(false)}>${children}</div>`}
  </div>`
}

const Pager = ({ data, onPage, noun }) => {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize))
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1
  return html`<div class="pager"><span class="muted">${
    pages > 1
      ? `${count(from)} to ${count(Math.min(data.total, data.page * data.pageSize))} of ${plural(data.total, noun)}`
      : plural(data.total, noun)
  }</span>
    ${
      pages > 1 &&
      html`<div><button type="button" disabled=${data.page <= 1} onClick=${() => onPage(data.page - 1)}><${Icon} name="left" />Previous</button>
    <button type="button" disabled=${data.page >= pages} onClick=${() => onPage(data.page + 1)}>Next<${Icon} name="right" /></button></div>`
    }
  </div>`
}

/** Any value of any field, as something a person reads. */
function Value({ value, type }) {
  if (value === null || value === undefined || value === '')
    return html`<span class="muted">Not set</span>`
  if (type === 'boolean' || typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (type === 'date') return html`<time title=${fullDate(value)}>${shortDate(value)}</time>`
  if (Array.isArray(value) && value.every((v) => typeof v !== 'object'))
    return value.join(', ') || html`<span class="muted">None</span>`
  if (typeof value === 'object') return html`<code>${JSON.stringify(value)}</code>`
  return String(value)
}

// --- signing in

/** The picture beside the sign-in form: a crowd, and the one person you came to look after. */
const Crowd = () =>
  html`<div class="crowd" aria-hidden="true"><div>${Array.from(
    { length: 63 },
    (
      _,
      i,
    ) => html`<svg key=${i} viewBox="0 0 64 64" class=${`tone-${(i * 5 + (i >> 3)) % 8}${i === 31 ? ' chosen' : ''}`}>
    <circle cx="32" cy="32" r="32" class="ground" /><path class="person-shape" d="M32 14a11.500 11.500 0 1 1 0 23 11.500 11.500 0 0 1 0-23M10.600 55.800C13 46.500 21.500 42 32 42s19 4.500 21.400 13.800A32 32 0 0 1 32 64a32 32 0 0 1-21.400-8.200Z" />
    <path class="shade" d="M32 14a11.500 11.500 0 0 1 0 23ZM32 42c10.500 0 19 4.500 21.400 13.800A32 32 0 0 1 32 64Z" /></svg>`,
  )}</div></div>`

function Gate({ session, refresh }) {
  const { signIn, authPrefix, state } = session
  const [step, setStep] = useState('start')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const auth = (path, body = {}) => call(`${authPrefix}${path}`, { method: 'POST', body })
  const run = (work) => async (event) => {
    event?.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(e.message)
    }
    setBusy(false)
  }
  const withPassword = run(async () => {
    const byName = signIn.username && !email.includes('@')
    const answer = byName
      ? await auth('/sign-in/username', { username: email, password })
      : await auth('/sign-in/email', { email, password })
    if (answer?.twoFactorRedirect) return setStep('totp')
    await refresh()
  })
  const social = (provider) =>
    run(async () => {
      const answer = await auth('/sign-in/social', {
        provider,
        callbackURL: PREFIX,
        errorCallbackURL: PREFIX,
      })
      if (answer?.url) location.href = answer.url
      else await refresh()
    })
  const sendCode = run(async () => {
    await auth('/email-otp/send-verification-otp', { email, type: 'sign-in' })
    setStep('otp')
  })
  const sendLink = run(async () => {
    await auth('/sign-in/magic-link', { email, callbackURL: PREFIX })
    setStep('sent')
  })
  const verify = run(async () => {
    if (step === 'otp') await auth('/sign-in/email-otp', { email, otp: code })
    else if (step === 'backup') await auth('/two-factor/verify-backup-code', { code })
    else await auth('/two-factor/verify-totp', { code })
    await refresh()
  })
  const signOut = run(async () => {
    await auth('/sign-out')
    await refresh()
  })
  const frame = (title, body) => html`<main class="gate"><div class="gate-card">
    <span class="mark"><${Icon} name="shield" /></span><p class="muted">${session.title}</p><h1>${title}</h1>
    ${body}${error && html`<p class="problem" role="alert">${error}</p>`}</div><${Crowd} /></main>`

  if (state === 'impersonating')
    return frame(
      `You are signed in as ${session.me.name || session.me.email}`,
      html`
      <p>The app now sees you as this user. Go back to your own account when you are done.</p>
      <a class="button primary" href=${session.appUrl}>Open the app</a>
      <button type="button" disabled=${busy} onClick=${run(async () => {
        await auth('/admin/stop-impersonating')
        await refresh()
      })}>Back to my account</button>`,
    )
  if (state === 'denied')
    return frame(
      'This account has no access',
      html`
      <p>${session.me.email} is signed in, but may not manage users. Ask an administrator for access.</p>
      ${
        session.development &&
        html`<div class="hint"><p>Building this app? Make yourself an administrator:</p>
        <${Copy} text=${`bunx tmn better-auth admin ${session.me.email}`} label="command" /></div>`
      }
      <button type="button" class="primary" disabled=${busy} onClick=${refresh}>Check again</button>
      <button type="button" disabled=${busy} onClick=${signOut}>Use another account</button>`,
    )

  if (step === 'sent')
    return frame(
      'Check your mail',
      html`<p>We sent a sign-in link to ${email}. It opens this page.</p>
      <button type="button" onClick=${() => setStep('start')}>Use another way</button>`,
    )
  if (step !== 'start') {
    const words = {
      totp: 'Enter the code from your authenticator app.',
      backup: 'Enter one of the backup codes you saved.',
      otp: `Enter the code we sent to ${email}.`,
    }
    return frame(
      'One more step',
      html`<form onSubmit=${verify}><p>${words[step]}</p>
      <label>Code<input id="code" class="code" required autocomplete="one-time-code" inputMode=${step === 'backup' ? 'text' : 'numeric'}
        value=${code} onInput=${(e) => setCode(e.target.value.trim())} ref=${(el) => el && !code && el.focus()} /></label>
      <button type="submit" class="primary" disabled=${busy}>Continue</button></form>
      ${step === 'totp' && html`<button type="button" class="plain" onClick=${() => setStep('backup')}>Use a backup code</button>`}
      <button type="button" class="plain" onClick=${() => {
        setStep('start')
        setCode('')
      }}>Start again</button>`,
    )
  }
  const mail = signIn.emailOtp || signIn.magicLink
  const none = !signIn.password && !mail && signIn.social.length === 0
  const params = new URLSearchParams(location.search)
  return frame(
    'Sign in to manage users',
    html`
    ${params.get('error') && html`<p class="problem" role="alert">Sign-in did not finish: ${params.get('error').replaceAll('_', ' ')}</p>`}
    ${
      (signIn.password || mail) &&
      html`<form onSubmit=${signIn.password ? withPassword : signIn.emailOtp ? sendCode : sendLink}>
      <label>${signIn.username ? 'Email or username' : 'Email'}<input id="email" type=${signIn.username ? 'text' : 'email'} required
        autocomplete="username" autocapitalize="none" value=${email} onInput=${(e) => setEmail(e.target.value.trim())} /></label>
      ${
        signIn.password &&
        html`<label>Password<input id="password" type="password" required autocomplete="current-password"
        value=${password} onInput=${(e) => setPassword(e.target.value)} /></label>`
      }
      <button type="submit" class="primary" disabled=${busy}>${signIn.password ? 'Sign in' : signIn.emailOtp ? 'Email me a code' : 'Email me a link'}</button>
      ${
        signIn.password &&
        mail &&
        html`<button type="button" disabled=${busy || !email} onClick=${signIn.emailOtp ? sendCode : sendLink}>
        ${signIn.emailOtp ? 'Email me a code instead' : 'Email me a link instead'}</button>`
      }
    </form>`
    }
    ${
      signIn.social.length > 0 &&
      html`<div class="social">${signIn.social.map(
        (p) =>
          html`<button key=${p.id} type="button" disabled=${busy} onClick=${social(p.id)}>Continue with ${p.name}</button>`,
      )}</div>`
    }
    ${(none || signIn.passkey) && html`<p class="muted">${none ? 'Sign in to the app first, then open this page again.' : 'Using a passkey? Sign in to the app first, then open this page again.'}</p>`}
    ${
      session.development &&
      signIn.password &&
      html`<div class="hint"><p>No administrator yet? Make one:</p>
      <${Copy} text="bunx tmn better-auth admin you@example.com --create" label="command" /></div>`
    }`,
  )
}

// --- overview

function SignUpChart({ days }) {
  const [over, setOver] = useState(null)
  const top = Math.max(1, ...days.map((d) => d.count))
  // a round number for the one gridline
  const step = 10 ** Math.floor(Math.log10(top))
  const mark = Math.max(1, Math.floor(top / step) * step)
  const name = (day) =>
    new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const shown = over === null ? null : days[over]
  return html`<figure class="chart" onMouseLeave=${() => setOver(null)}>
    <div class="plot">
      <div class="grid" style=${{ bottom: `${(mark / top) * 100}%` }}><span>${count(mark)}</span></div>
      <ol>${days.map(
        (
          d,
          i,
        ) => html`<li key=${d.day} class=${over === i ? 'over' : ''} onMouseEnter=${() => setOver(i)}>
        <i style=${{ height: d.count ? `max(3px, ${(d.count / top) * 100}%)` : '0' }} />
        <span class="sr">${name(d.day)}: ${plural(d.count, 'sign-up')}</span></li>`,
      )}</ol>
      ${
        shown &&
        html`<div class="tip" style=${{ left: `clamp(56px, ${((over + 0.5) / days.length) * 100}%, calc(100% - 56px))` }}>
        <b>${plural(shown.count, 'sign-up')}</b><span>${name(shown.day)}</span></div>`
      }
    </div>
    <figcaption><span>${name(days[0].day)}</span><span>${name(days[14].day)}</span><span>Today</span></figcaption>
  </figure>`
}

function Overview({ session }) {
  const { data, error, reload } = useApi(`/overview?offset=${new Date().getTimezoneOffset()}`)
  const latest = useApi('/users?sort=createdAt&direction=desc')
  if (error) return html`<${Failed} error=${error} retry=${reload} />`
  if (!data) return html`<${Skeleton} rows=${8} />`
  const change = data.newUsers - data.newUsersBefore
  const facts = [
    data.activeSessions !== null && ['Active sessions', count(data.activeSessions)],
    ['Verified email', data.total ? `${Math.round((data.verified / data.total) * 100)}%` : '0%'],
    data.organizations !== null && ['Organizations', count(data.organizations), '/organizations'],
    data.banned !== null && ['Banned', count(data.banned), '/users?is.banned=true'],
  ].filter(Boolean)
  const most = Math.max(1, ...data.methods.map((m) => m.count))
  return html`<section class="growth">
      <div class="headline"><h1><b>${count(data.total)}</b> ${data.total === 1 ? 'user' : 'users'}</h1>
        <p>${data.newUsers === 0 ? 'Nobody signed up' : `${count(data.newUsers)} signed up`} in the last 30 days${
          data.newUsersBefore > 0 || change < 0
            ? html`, ${change === 0 ? 'the same as' : html`<strong>${count(Math.abs(change))} ${change > 0 ? 'more' : 'fewer'}</strong> than`} in the 30 before`
            : ''
        }.</p>
        <dl>${facts.map(([label, value, href]) => html`<div key=${label}><dt>${label}</dt><dd>${href ? html`<a href=${`#${href}`}>${value}</a>` : value}</dd></div>`)}</dl></div>
      <${SignUpChart} days=${data.signUps} />
    </section>
    <div class="split">
      <section><header class="bar"><h2>Newest users</h2><a href="#/users">See all</a></header>
        ${
          latest.error
            ? html`<${Failed} error=${latest.error} />`
            : !latest.data
              ? html`<${Skeleton} rows=${5} />`
              : latest.data.users.length === 0
                ? html`<${Empty} title="No users yet">People appear here as they sign up.<//>`
                : html`<ul class="people">${latest.data.users.slice(0, 6).map(
                    (u) => html`<li key=${u.id}><a href=${`#${at('users', u.id)}`}>
            <${Avatar} user=${u} /><span><b>${u.name || u.email}</b><small>${u.email}</small></span><${When} value=${u.createdAt} /></a></li>`,
                  )}</ul>`
        }
      </section>
      <section><header class="bar"><h2>How people sign in</h2></header>
        ${
          data.methods.length === 0
            ? html`<${Empty} title="No passwords or social sign-in">This app signs people in another way, such as a link by mail or a passkey.<//>`
            : html`<ul class="methods">${data.methods.map(
                (m) => html`<li key=${m.id}><span>${m.name}</span><b>${count(m.count)}</b>
          <i><i style=${{ width: `${(m.count / most) * 100}%` }} /></i></li>`,
              )}</ul>
        <p class="muted note">Accounts by method. One person may use several.</p>`
        }
      </section>
    </div>`
}

// --- the list

const COLUMNS_KEY = 'temenos-users-columns'
const storedColumns = () => {
  try {
    const list = JSON.parse(localStorage.getItem(COLUMNS_KEY))
    return Array.isArray(list) ? list : null
  } catch {
    return null
  }
}

function Users({ session, query }) {
  const optional = session.fields.filter(
    (f) => !['name', 'email', 'image', 'emailVerified', 'banned'].includes(f.name),
  )
  const [columns, setColumns] = useState(
    () =>
      storedColumns() ?? ['role', 'createdAt'].filter((n) => optional.some((f) => f.name === n)),
  )
  const [creating, setCreating] = useState(false)
  const [text, setText] = useState(query.get('search') ?? '')
  const { data, error, loading, reload } = useApi(`/users?${query}`)
  const change = (values) => {
    const next = new URLSearchParams(query)
    next.delete('page')
    for (const [k, v] of Object.entries(values))
      v === '' || v === null ? next.delete(k) : next.set(k, v)
    go('/users', next)
  }
  // typing waits a moment; the address follows
  useEffect(() => {
    if (text === (query.get('search') ?? '')) return
    const timer = setTimeout(() => change({ search: text }), 250)
    return () => clearTimeout(timer)
  }, [text])
  const toggle = (name) => {
    const next = columns.includes(name) ? columns.filter((c) => c !== name) : [...columns, name]
    setColumns(next)
    try {
      localStorage.setItem(COLUMNS_KEY, JSON.stringify(next))
    } catch {}
  }
  const shown = optional.filter((f) => columns.includes(f.name))
  const sort = query.get('sort') ?? 'createdAt'
  const direction = query.get('direction') ?? 'desc'
  const Sortable = ({ name, children }) => {
    const on = sort === name
    return html`<th aria-sort=${on ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" class="plain" onClick=${() => change({ sort: name, direction: on && direction === 'desc' ? 'asc' : 'desc' })}>
        ${children}<span class=${on ? `sort ${direction}` : 'sort off'}><${Icon} name="down" /></span></button></th>`
  }
  const filters = session.fields.filter(
    (f) => f.filter && (f.name !== 'role' || session.roles.known.length > 0),
  )
  const choicesOf = (f) => {
    if (f.type !== 'boolean')
      return (f.name === 'role' ? session.roles.known : f.choices).map((c) => [c, c])
    // a column that may be empty has no reliable "no"
    return f.required
      ? [
          ['true', 'Yes'],
          ['false', 'No'],
        ]
      : [['true', 'Yes']]
  }
  const active = filters.filter((f) => query.get(`is.${f.name}`))
  const filtering = [...query.keys()].some((k) => k === 'search' || k.startsWith('is.'))
  return html`<header class="top"><h1>Users</h1>
      ${session.can.create && html`<button type="button" class="primary" onClick=${() => setCreating(true)}><${Icon} name="plus" />Add user</button>`}</header>
    <div class="tools">
      <label class="find"><${Icon} name="search" /><span class="sr">Search users</span>
        <input id="find" type="search" placeholder=${`Search by name, email${session.fields.some((f) => f.name === 'username') ? ', username' : ''} or ID`}
          value=${text} onInput=${(e) => setText(e.target.value)} /></label>
      <${Menu} label="Filter">
        ${filters.map(
          (
            f,
          ) => html`<label key=${f.name} class="pick">${f.label}<select value=${query.get(`is.${f.name}`) ?? ''}
            onChange=${(e) => change({ [`is.${f.name}`]: e.target.value })}>
            <option value="">Any</option>
            ${choicesOf(f).map(([value, label]) => html`<option key=${value} value=${value}>${label}</option>`)}
          </select></label>`,
        )}<//>
      <${Menu} label="Columns">${optional.map((f) => html`<label key=${f.name} class="tick"><input type="checkbox" checked=${columns.includes(f.name)} onChange=${() => toggle(f.name)} />${f.label}</label>`)}<//>
    </div>
    ${
      active.length > 0 &&
      html`<div class="chips">${active.map((f) => {
        const value = query.get(`is.${f.name}`)
        const label = choicesOf(f).find(([v]) => v === value)?.[1] ?? value
        return html`<button key=${f.name} type="button" onClick=${() => change({ [`is.${f.name}`]: '' })} aria-label=${`Stop filtering by ${f.label}`}>${f.label}: ${label}<${Icon} name="x" /></button>`
      })}</div>`
    }
    ${
      error
        ? html`<${Failed} error=${error} retry=${reload} />`
        : !data
          ? html`<${Skeleton} rows=${10} />`
          : data.users.length === 0
            ? filtering
              ? html`<${Empty} title="Nobody matches"><button type="button" onClick=${() => {
                  setText('')
                  go('/users')
                }}>Clear search and filters</button><//>`
              : html`<${Empty} title="No users yet">People appear here as they sign up.<//>`
            : html`<div class=${loading ? 'table busy' : 'table'}><table class="list"><thead><tr>
        <${Sortable} name="name">User<//><th>Status</th>${shown.map((f) => html`<${Sortable} key=${f.name} name=${f.name}>${f.label}<//>`)}</tr></thead>
      <tbody>${data.users.map(
        (
          u,
        ) => html`<tr key=${u.id} onClick=${(e) => !e.target.closest('a') && !getSelection().toString() && go(at('users', u.id))}>
        <td><a class="person" href=${`#${at('users', u.id)}`}><${Avatar} user=${u} /><span><b>${u.name || 'No name'}</b><small>${u.email}</small></span></a></td>
        <td><${Status} user=${u} /></td>
        ${shown.map(
          (f) =>
            html`<td key=${f.name} data-label=${f.label}>${
              f.name === 'role'
                ? rolesOf(u).map((r) => html`<${Tag} key=${r}>${r}<//> `)
                : f.name === 'createdAt' || f.name === 'updatedAt'
                  ? html`<${When} value=${u[f.name]} />`
                  : html`<${Value} value=${u[f.name]} type=${f.type} />`
            }</td>`,
        )}</tr>`,
      )}</tbody></table></div>
      <${Pager} data=${data} noun="user" onPage=${(page) => {
        const q = new URLSearchParams(query)
        q.set('page', page)
        go('/users', q)
      }} />`
    }
    ${creating && html`<${CreateUser} session=${session} onClose=${() => setCreating(false)} />`}`
}

const randomPassword = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(15)))).replace(/[+/=]/g, 'x')

function CreateUser({ session, onClose }) {
  const extra = session.fields.filter(
    (f) => f.edit === 'update' && f.required && !['name', 'image'].includes(f.name),
  )
  const [form, setForm] = useState({ email: '', name: '', password: '', role: '' })
  const [data, setData] = useState({})
  const set = (name) => (e) => setForm({ ...form, [name]: e.target.value })
  return html`<${FormDialog} title="Add user" submit="Add user" onClose=${onClose} onSubmit=${async () => {
    const { id } = await api('/users', {
      method: 'POST',
      body: {
        email: form.email.trim(),
        name: form.name.trim(),
        ...(form.password && { password: form.password }),
        ...(form.role && { role: [form.role] }),
        ...(Object.keys(data).length > 0 && { data }),
      },
    })
    toast('User added')
    go(at('users', id))
  }}>
    <label>Name<input id="new-name" required value=${form.name} onInput=${set('name')} /></label>
    <label>Email<input id="new-email" type="email" required value=${form.email} onInput=${set('email')} /></label>
    ${
      session.signIn.password &&
      html`<${PasswordField} value=${form.password} min=${session.minPasswordLength} onChange=${(password) => setForm({ ...form, password })}
      help="Leave empty for someone who signs in another way." />`
    }
    ${
      session.can.role &&
      session.roles.known.length > 0 &&
      html`<label>Role<select value=${form.role} onChange=${set('role')}><option value="">Default role</option>
      ${session.roles.known.map((r) => html`<option key=${r}>${r}</option>`)}</select></label>`
    }
    ${extra.map((f) => html`<${Input} key=${f.name} field=${f} value=${data[f.name]} onChange=${(v) => setData({ ...data, [f.name]: v })} />`)}
  <//>`
}

const PasswordField = ({ value, min, onChange, help, required }) =>
  html`<label>Password<span class="with"><input id="new-password" class="mono" autocomplete="off" spellcheck=${false} minlength=${min} required=${required}
    value=${value} onInput=${(e) => onChange(e.target.value)} /><button type="button" onClick=${() => onChange(randomPassword())}>Generate</button></span>
    <small>${help ? `${help} ` : ''}At least ${min} characters. It is shown only now.</small></label>`

// --- one user

const toLocalInput = (value) => {
  if (!value) return ''
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

/** The right control for a field of the Better Auth configuration. */
function Input({ field, value, onChange, disabled }) {
  const id = `field-${field.name}`
  if (field.type === 'boolean')
    return html`<label class="switch"><input id=${id} type="checkbox" role="switch" checked=${value === true} disabled=${disabled} onChange=${(e) => onChange(e.target.checked)} />${field.label}</label>`
  const common = { id, disabled, required: field.required && field.name !== 'image' }
  let control
  if (field.type === 'choice')
    control = html`<select ...${common} value=${value ?? ''} onChange=${(e) => onChange(e.target.value || null)}>
      <option value="" disabled=${field.required}>${field.required ? 'Choose' : 'Not set'}</option>${field.choices.map((c) => html`<option key=${c} value=${c}>${c}</option>`)}</select>`
  else if (field.type === 'date')
    control = html`<input ...${common} type="datetime-local" value=${toLocalInput(value)} onInput=${(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)} />`
  else if (field.type === 'number')
    control = html`<input ...${common} type="number" step="any" value=${value ?? ''} onInput=${(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />`
  else if (field.type === 'list')
    control = html`<${Lines} common=${common} value=${value} onChange=${onChange} />`
  else if (field.type === 'json')
    control = html`<${Json} common=${common} value=${value} onChange=${onChange} />`
  else
    control = html`<input ...${common} type=${field.name === 'email' ? 'email' : 'text'} value=${value ?? ''} onInput=${(e) => onChange(e.target.value === '' ? null : e.target.value)} />`
  return html`<label>${field.label}${control}</label>`
}

function Lines({ common, value, onChange }) {
  const [text, setText] = useState((value ?? []).join('\n'))
  return html`<textarea ...${common} rows="3" value=${text} onInput=${(e) => {
    setText(e.target.value)
    onChange(
      e.target.value
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
    )
  }} /><small>One per line.</small>`
}

function Json({ common, value, onChange }) {
  const [text, setText] = useState(value == null ? '' : JSON.stringify(value, null, 2))
  return html`<textarea ...${common} class="mono" rows="5" value=${text} onInput=${(e) => {
    const next = e.target.value
    setText(next)
    try {
      const parsed = next.trim() ? JSON.parse(next) : null
      e.target.setCustomValidity('')
      onChange(parsed)
    } catch {
      e.target.setCustomValidity('This is not valid JSON')
    }
  }} />`
}

function Profile({ session, user, reload }) {
  const [draft, setDraft] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  // switches last, so the text fields line up
  const editable = session.fields
    .filter((f) => f.edit)
    .sort((a, b) => (a.type === 'boolean') - (b.type === 'boolean'))
  const fixed = session.fields.filter(
    (f) => !f.edit && !['role', 'banned', 'banReason', 'banExpires'].includes(f.name),
  )
  const changed = Object.keys(draft).length > 0
  const save = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api(at('users', user.id), { method: 'PATCH', body: draft })
      toast('Changes saved')
      setDraft({})
      reload()
    } catch (e) {
      setError(e)
      const field = e.field && document.getElementById(`field-${e.field}`)
      field?.focus()
    }
    setBusy(false)
  }
  const set = (field) => (value) => {
    const next = { ...draft, [field.name]: value }
    if (JSON.stringify(value) === JSON.stringify(user[field.name] ?? null)) delete next[field.name]
    setDraft(next)
  }
  const label = (name) => session.fields.find((f) => f.name === name)?.label
  return html`<div class="profile"><form onSubmit=${save} key=${JSON.stringify(user)}>
      <div class="fields two">${editable.map(
        (f) => html`<${Input} key=${f.name} field=${f} disabled=${!session.can[f.edit]}
        value=${f.name in draft ? draft[f.name] : user[f.name]} onChange=${set(f)} />`,
      )}</div>
      ${error && html`<p class="problem" role="alert">${error.field ? `${label(error.field)}: ` : ''}${error.message}</p>`}
      ${
        session.can.update &&
        html`<footer><button type="submit" class="primary" disabled=${busy || !changed}>Save changes</button>
        ${
          changed &&
          html`<button type="button" onClick=${() => {
            setDraft({})
            setError(null)
          }}>Discard</button>`
        }</footer>`
      }
    </form>
    <dl class="facts"><div><dt>User ID</dt><dd><${Copy} text=${String(user.id)} label="user ID" /></dd></div>
      ${fixed.map((f) => html`<div key=${f.name}><dt>${f.label}</dt><dd>${f.type === 'date' ? html`${fullDate(user[f.name])}` : html`<${Value} value=${user[f.name]} type=${f.type} />`}</dd></div>`)}</dl></div>`
}

function Sessions({ session, user, sessions, act }) {
  if (sessions === null)
    return html`<${Empty} title="Not shown">Your account may not see sessions.<//>`
  if (sessions.length === 0)
    return html`<${Empty} title="Not signed in anywhere">Sessions appear here when this person signs in.<//>`
  return html`<ul class="rows">${sessions.map((s) => {
    const d = device(s.userAgent)
    const own = s.id === session.sessionId
    return html`<li key=${s.id}><span class="glyph"><${Icon} name=${d.mobile ? 'phone' : 'laptop'} /></span>
      <div><b title=${s.userAgent}>${d.name}</b>${own && html` <${Tag} tone="ok">This is you<//>`}${s.impersonatedBy && html` <${Tag} tone="warn">Opened by an administrator<//>`}
        <small>${s.ipAddress ? `${s.ipAddress}, ` : ''}active <${When} value=${s.updatedAt} />, signed in ${shortDate(s.createdAt)}, ends <${When} value=${s.expiresAt} /></small></div>
      ${session.can.revoke && !own && html`<button type="button" onClick=${() => act(() => api(at('users', user.id, 'sessions', s.id), { method: 'DELETE' }), 'Session ended')}>End session</button>`}</li>`
  })}</ul>`
}

function SignIn({ session, user, accounts, ask }) {
  const name = (id) =>
    id === 'credential' ? 'Password' : (session.signIn.social.find((p) => p.id === id)?.name ?? id)
  return html`${
    session.has.twoFactor &&
    html`<ul class="rows"><li><span class="glyph"><${Icon} name="shield" /></span>
      <div><b>Two-factor sign-in</b><small>${user.twoFactorEnabled ? 'On: a code is asked for after the password' : 'Off'}</small></div>
      ${user.twoFactorEnabled && session.can.update && html`<button type="button" onClick=${() => ask('two-factor')}>Turn off</button>`}</li></ul>`
  }
    ${
      accounts.length === 0
        ? html`<${Empty} title="No password or linked account">This person signs in another way, such as a link by mail or a passkey.<//>`
        : html`<ul class="rows">${accounts.map(
            (
              a,
            ) => html`<li key=${a.id}><span class="glyph"><${Icon} name=${a.providerId === 'credential' ? 'key' : 'link'} /></span>
      <div><b>${name(a.providerId)}</b><small>${a.providerId === 'credential' ? '' : `Account ${a.accountId}, `}added ${shortDate(a.createdAt)}</small></div>
      ${session.can.update && html`<button type="button" onClick=${() => ask({ unlink: a, last: accounts.length === 1, name: name(a.providerId) })}>Remove</button>`}</li>`,
          )}</ul>`
    }`
}

function Rows({ columns, rows, names = {}, action }) {
  return html`<div class="table"><table class="stack"><thead><tr>${columns.map((c) => html`<th key=${c.name}>${c.label}</th>`)}${action && html`<th><span class="sr">Actions</span></th>`}</tr></thead>
    <tbody>${rows.map(
      (r, i) =>
        html`<tr key=${r.id ?? i}>${columns.map((c) => {
          const named = names[c.name]?.[r[c.name]]
          return html`<td key=${c.name} data-label=${c.label}>${named ? (c.name === 'organizationId' ? html`<a href=${`#${at('organizations', r[c.name])}`}>${named}</a>` : named) : html`<${Value} value=${r[c.name]} type=${c.type} />`}</td>`
        })}${action && html`<td class="end">${action(r)}</td>`}</tr>`,
    )}</tbody></table></div>`
}

function SectionTab({ user, section, session, act }) {
  const { data, error, reload } = useApi(at('users', user.id, 'data', section.key))
  if (error) return html`<${Failed} error=${error} retry=${reload} />`
  if (!data) return html`<${Skeleton} rows=${3} />`
  if (data.rows.length === 0)
    return html`<${Empty} title="Nothing here">${`This user has no ${section.label.toLowerCase()}.`}<//>`
  const remove = (r) =>
    html`<button type="button" onClick=${() =>
      act(async () => {
        await api(at('users', user.id, section.key, r.id), { method: 'DELETE' })
        reload()
      }, 'Removed')}>Remove</button>`
  return html`<${Rows} columns=${section.fields} rows=${data.rows} names=${data.names} action=${section.removable && session.can.update ? remove : null} />
    ${section.count > data.rows.length && html`<p class="muted note">The first ${count(data.rows.length)} of ${count(section.count)}.</p>`}`
}

const titleOf = (name) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d/

function AppTab({ user, label }) {
  const { data, error, reload } = useApi(at('users', user.id, 'app', label))
  if (error) return html`<${Failed} error=${error} retry=${reload} />`
  if (!data) return html`<${Skeleton} rows=${3} />`
  if (data.rows.length === 0)
    return html`<${Empty} title="Nothing here">${`This user has no ${label.toLowerCase()}.`}<//>`
  const names = [...new Set(data.rows.flatMap((r) => Object.keys(r)))]
  const columns = names.map((name) => ({
    name,
    label: titleOf(name),
    type: data.rows.some((r) => typeof r[name] === 'string' && ISO.test(r[name]))
      ? 'date'
      : 'string',
  }))
  return html`<${Rows} columns=${columns} rows=${data.rows} />`
}

const BAN_TIMES = [
  ['', 'Until I lift it'],
  ['86400', '1 day'],
  ['604800', '1 week'],
  ['2592000', '30 days'],
]

function UserPage({ session, id, tab }) {
  const { data, error, reload } = useApi(at('users', id))
  const [asking, setAsking] = useState(null)
  if (error)
    return html`<a class="back" href="#/users"><${Icon} name="left" />Users</a>${
      error.status === 404
        ? html`<${Empty} title="This user does not exist">They may have been deleted.<//>`
        : html`<${Failed} error=${error} retry=${reload} />`
    }`
  if (!data || String(data.user.id) !== id) return html`<${Skeleton} rows=${8} />`
  const { user } = data
  const { can, has } = session
  const self = String(user.id) === session.me.id
  const act = async (work, done) => {
    try {
      await work()
      toast(done)
      reload()
    } catch (e) {
      toast(e.message, true)
    }
  }
  const action = (name, body) =>
    api(at('users', id, 'actions', name), { method: 'POST', body: body ?? {} })
  const download = async () => {
    try {
      const document_ = await api(at('users', id, 'export'))
      const link = document.createElement('a')
      link.href = URL.createObjectURL(
        new Blob([JSON.stringify(document_, null, 2)], { type: 'application/json' }),
      )
      link.download = `user-${id}.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch (e) {
      toast(e.message, true)
    }
  }
  const impersonate = async () => {
    try {
      await call(`${session.authPrefix}/admin/impersonate-user`, {
        method: 'POST',
        body: { userId: id },
      })
      session.refresh()
    } catch (e) {
      toast(e.message, true)
    }
  }
  const tabs = [
    ['profile', 'Profile'],
    ['sessions', 'Sessions', data.sessions?.length],
    ['sign-in', 'Sign-in', data.accounts.length],
    ...data.sections.map((s) => [`data-${s.key}`, s.label, s.count]),
    ...session.userData.map((label) => [`app-${label}`, label]),
  ]
  const open = tabs.some(([key]) => key === tab) ? tab : 'profile'
  const section = data.sections.find((s) => `data-${s.key}` === open)
  return html`<a class="back" href="#/users"><${Icon} name="left" />Users</a>
    <header class="who"><${Avatar} user=${user} size="large" />
      <div><h1>${user.name || user.email}</h1><p>${user.email}</p>
        <p class="tags"><${Status} user=${user} />${rolesOf(user).map((r) => html`<${Tag} key=${r}>${r}<//>`)}${self && html`<${Tag} tone="accent">You<//>`}</p></div>
      <div class="actions">
        ${can.impersonate && !self && !user.banned && html`<button type="button" onClick=${impersonate}>Sign in as this user</button>`}
        <${Menu} label="Actions">
          ${can.role && html`<button type="button" onClick=${() => setAsking('role')}>Change role</button>`}
          ${can.password && html`<button type="button" onClick=${() => setAsking('password')}>Set a new password</button>`}
          ${can.update && has.resetMail && html`<button type="button" onClick=${() => act(() => action('reset-mail'), 'Password reset mail sent')}>Send password reset mail</button>`}
          ${can.update && has.verificationMail && user.emailVerified === false && html`<button type="button" onClick=${() => act(() => action('verification-mail'), 'Verification mail sent')}>Send verification mail</button>`}
          ${can.revoke && data.sessions?.length > 0 && html`<button type="button" onClick=${() => setAsking('sign-out')}>Sign out everywhere</button>`}
          <button type="button" onClick=${download}>Download their data</button>
          ${
            can.ban &&
            !self &&
            (user.banned
              ? html`<button type="button" onClick=${() => act(() => action('unban'), 'Ban lifted')}>Lift the ban</button>`
              : html`<button type="button" class="danger" onClick=${() => setAsking('ban')}>Ban user</button>`)
          }
          ${can.delete && !self && html`<button type="button" class="danger" onClick=${() => setAsking('delete')}>Delete user</button>`}
        <//></div></header>
    ${user.banned && html`<p class="notice bad"><b>Banned${user.banExpires ? ` until ${fullDate(user.banExpires)}` : ''}.</b> ${user.banReason || ''}</p>`}
    <nav class="tabs" aria-label="About this user">${tabs.map(([key, label, n]) => html`<a key=${key} href=${`#${at('users', id, key)}`} aria-current=${key === open ? 'page' : null}>${label}${n !== undefined && html`<span>${count(n)}</span>`}</a>`)}</nav>
    <div class="panel">
      ${open === 'profile' && html`<${Profile} session=${session} user=${user} reload=${reload} />`}
      ${open === 'sessions' && html`<${Sessions} session=${session} user=${user} sessions=${data.sessions} act=${act} />`}
      ${open === 'sign-in' && html`<${SignIn} session=${session} user=${user} accounts=${data.accounts} ask=${setAsking} />`}
      ${section && html`<${SectionTab} key=${section.key} session=${session} user=${user} section=${section} act=${act} />`}
      ${open.startsWith('app-') && html`<${AppTab} key=${open} user=${user} label=${open.slice(4)} />`}
    </div>
    ${asking && html`<${Ask} what=${asking} session=${session} user=${user} action=${action} reload=${reload} onClose=${() => setAsking(null)} />`}`
}

function Ask({ what, session, user, action, reload, onClose }) {
  const name = user.name || user.email
  const [roles, setRoles] = useState(rolesOf(user))
  const [reason, setReason] = useState('')
  const [seconds, setSeconds] = useState('')
  const [password, setPassword] = useState('')
  const [typed, setTyped] = useState('')
  const done = (work, text) => async () => {
    await work()
    toast(text)
    reload()
  }
  if (what === 'role') {
    const known = [...new Set([...session.roles.known, ...rolesOf(user)])]
    return html`<${FormDialog} title=${`Change the role of ${name}`} submit="Change role" onClose=${onClose} ready=${roles.length > 0}
      onSubmit=${done(() => action('role', { roles }), 'Role changed')}>
      ${
        session.roles.known.length === 0
          ? html`<label>Role<input id="role" required value=${roles[0] ?? ''} onInput=${(e) => setRoles(e.target.value.trim() ? [e.target.value.trim()] : [])} /><small>Your configuration does not list the roles, so check the spelling.</small></label>`
          : known.map(
              (
                r,
              ) => html`<label key=${r} class="tick"><input type=${session.roles.several ? 'checkbox' : 'radio'} name="role" checked=${roles.includes(r)}
            onChange=${(e) => setRoles(session.roles.several ? (e.target.checked ? [...roles, r] : roles.filter((x) => x !== r)) : [r])} />${r}</label>`,
            )
      }<//>`
  }
  if (what === 'password')
    return html`<${FormDialog} title=${`Set a new password for ${name}`} submit="Set password" onClose=${onClose}
      onSubmit=${done(() => action('password', { password }), 'Password set')}>
      <${PasswordField} value=${password} min=${session.minPasswordLength} onChange=${setPassword} required help="They are signed out everywhere and sign in with this one." /><//>`
  if (what === 'ban')
    return html`<${FormDialog} title=${`Ban ${name}?`} submit="Ban user" danger onClose=${onClose}
      onSubmit=${done(() => action('ban', { ...(reason && { reason }), ...(seconds && { seconds: Number(seconds) }) }), 'User banned')}>
      <p>They are signed out everywhere and cannot sign in.</p>
      <label>Reason<input id="reason" value=${reason} maxlength="500" onInput=${(e) => setReason(e.target.value)} /></label>
      <label>How long<select value=${seconds} onChange=${(e) => setSeconds(e.target.value)}>${BAN_TIMES.map(([v, l]) => html`<option key=${v} value=${v}>${l}</option>`)}</select></label><//>`
  if (what === 'sign-out')
    return html`<${FormDialog} title=${`Sign ${name} out everywhere?`} submit="Sign out everywhere" onClose=${onClose}
      onSubmit=${done(() => action('sign-out'), 'Signed out everywhere')}><p>Every session ends. They can sign in again.</p><//>`
  if (what === 'two-factor')
    return html`<${FormDialog} title=${`Turn off two-factor for ${name}?`} submit="Turn off" danger onClose=${onClose}
      onSubmit=${done(() => action('reset-two-factor'), 'Two-factor turned off')}><p>For someone who lost their device. Their password alone is then enough to sign in, until they set it up again.</p><//>`
  if (what === 'delete')
    return html`<${FormDialog} title=${`Delete ${name}?`} submit="Delete user" danger onClose=${onClose} ready=${typed.trim().toLowerCase() === user.email}
      onSubmit=${async () => {
        await api(at('users', user.id), { method: 'DELETE' })
        toast('User deleted')
        go('/users')
      }}><p>Their account, sessions and sign-in methods are removed. This cannot be undone.</p>
      <label>Type ${user.email} to confirm<input id="confirm" autocomplete="off" value=${typed} onInput=${(e) => setTyped(e.target.value)} /></label><//>`
  return html`<${FormDialog} title=${`Remove ${what.name} from ${name}?`} submit="Remove" danger onClose=${onClose}
    onSubmit=${done(() => api(at('users', user.id, 'accounts', what.unlink.id), { method: 'DELETE' }), 'Sign-in method removed')}>
    <p>${what.last ? 'This is their only password or linked account. Without it they may not be able to sign in.' : 'They can still sign in with their other methods.'}</p><//>`
}

// --- organizations

function Organizations({ query }) {
  const [text, setText] = useState(query.get('search') ?? '')
  const { data, error, reload } = useApi(`/organizations?${query}`)
  useEffect(() => {
    if (text === (query.get('search') ?? '')) return
    const timer = setTimeout(() => go('/organizations', text ? { search: text } : undefined), 250)
    return () => clearTimeout(timer)
  }, [text])
  return html`<header class="top"><h1>Organizations</h1></header>
    <div class="tools"><label class="find"><${Icon} name="search" /><span class="sr">Search organizations</span>
      <input id="find" type="search" placeholder="Search by name or slug" value=${text} onInput=${(e) => setText(e.target.value)} /></label></div>
    ${
      error
        ? html`<${Failed} error=${error} retry=${reload} />`
        : !data
          ? html`<${Skeleton} />`
          : data.organizations.length === 0
            ? html`<${Empty} title=${query.get('search') ? 'No organization matches' : 'No organizations yet'} />`
            : html`<div class="table"><table class="list"><thead><tr><th>Organization</th><th>Members</th><th>Created</th></tr></thead><tbody>
      ${data.organizations.map(
        (
          o,
        ) => html`<tr key=${o.id} onClick=${(e) => !e.target.closest('a') && go(at('organizations', o.id))}>
        <td><a class="person" href=${`#${at('organizations', o.id)}`}><${Avatar} user=${o} /><span><b>${o.name}</b><small>${o.slug}</small></span></a></td>
        <td data-label="Members">${count(o.members)}</td><td data-label="Created"><${When} value=${o.createdAt} /></td></tr>`,
      )}</tbody></table></div>
      <${Pager} data=${data} noun="organization" onPage=${(page) => {
        const q = new URLSearchParams(query)
        q.set('page', page)
        go('/organizations', q)
      }} />`
    }`
}

function Organization({ id, query }) {
  const { data, error, reload } = useApi(`${at('organizations', id)}?${query}`)
  const back = html`<a class="back" href="#/organizations"><${Icon} name="left" />Organizations</a>`
  if (error) return html`${back}<${Failed} error=${error} retry=${reload} />`
  if (!data) return html`<${Skeleton} rows=${8} />`
  const { organization } = data
  return html`${back}<header class="who"><${Avatar} user=${organization} size="large" /><div><h1>${organization.name}</h1><p>${organization.slug}</p>
      <p class="tags"><${Tag}>${plural(data.total, 'member')}<//><${Tag}>Created ${shortDate(organization.createdAt)}<//></p></div></header>
    <h2>Members</h2><div class="table"><table class="list"><thead><tr><th>Member</th><th>Role</th><th>Joined</th></tr></thead><tbody>
      ${data.members.map(
        (
          m,
        ) => html`<tr key=${m.id} onClick=${(e) => !e.target.closest('a') && go(at('users', m.id))}><td><a class="person" href=${`#${at('users', m.id)}`}><${Avatar} user=${m} /><span><b>${m.name || 'No name'}</b><small>${m.email}</small></span></a></td>
        <td data-label="Role">${rolesOf(m).map((r) => html`<${Tag} key=${r}>${r}<//> `)}</td><td data-label="Joined"><${When} value=${m.createdAt} /></td></tr>`,
      )}</tbody></table></div>
    <${Pager} data=${data} noun="member" onPage=${(page) => go(at('organizations', id), { page })} />
    ${
      data.invitations.length > 0 &&
      html`<h2>Waiting for an answer</h2><${Rows} rows=${data.invitations}
      columns=${[{ name: 'email', label: 'Email' }, { name: 'role', label: 'Role' }, { name: 'expiresAt', label: 'Expires', type: 'date' }]} />`
    }`
}

// --- what the configuration turns on

const PERMISSIONS = {
  create: 'Add users',
  update: 'Edit users',
  email: 'Change email addresses',
  phone: 'Change phone numbers',
  role: 'Change roles',
  ban: 'Ban users',
  password: 'Set passwords',
  impersonate: 'Sign in as a user',
  delete: 'Delete users',
  sessions: 'See sessions',
  revoke: 'End sessions',
}

function Setup({ session }) {
  const { signIn, can, has } = session
  const ways = [
    signIn.password && 'Password',
    signIn.username && 'Username',
    signIn.emailOtp && 'Code by mail',
    signIn.magicLink && 'Link by mail',
    signIn.passkey && 'Passkey',
    ...signIn.social.map((p) => p.name),
  ].filter(Boolean)
  const add = [
    !has.admin && ['admin()', 'adds users, bans, sets passwords and signs in as a user'],
    !has.twoFactor && ['twoFactor()', 'asks for a code after the password'],
    !has.organizations && ['organization()', 'adds teams of users, with their own page here'],
  ].filter(Boolean)
  return html`<header class="top"><h1>Configuration</h1></header>
    <p class="lead">Read from this app's Better Auth configuration. Change the code and this dashboard follows.</p>
    <div class="split even"><section><h2>Ways to sign in</h2><ul class="checks">${ways.map((w) => html`<li key=${w}><${Icon} name="check" />${w}</li>`)}</ul>
        <h2>Plugins</h2>${session.plugins.length ? html`<p class="tags">${session.plugins.map((p) => html`<${Tag} key=${p}>${p}<//>`)}</p>` : html`<p class="muted">None</p>`}
        ${add.length > 0 && html`<h2>You could add</h2><dl class="could">${add.map(([code, text]) => html`<div key=${code}><dt><code>${code}</code></dt><dd>${text}</dd></div>`)}</dl>`}</section>
      <section><h2>What you may do here</h2><ul class="checks">${Object.entries(PERMISSIONS)
        .filter(([key]) => key !== 'phone' || session.fields.some((f) => f.name === 'phoneNumber'))
        .map(
          ([key, text]) =>
            html`<li key=${key} class=${can[key] ? '' : 'off'}><${Icon} name=${can[key] ? 'check' : 'x'} />${text}${!can[key] && html`<span class="sr"> (not allowed)</span>`}</li>`,
        )}</ul></section></div>
    <h2>Fields of a user</h2><${Rows} columns=${[{ name: 'label', label: 'Field' }, { name: 'name', label: 'Name in the code' }, { name: 'type', label: 'Type' }, { name: 'required', label: 'Required', type: 'boolean' }]}
      rows=${session.fields.map((f) => ({ ...f, id: f.name, type: f.choices ? f.choices.join(', ') : f.type }))} />`
}

// --- the frame

function Palette({ session, onClose }) {
  const [text, setText] = useState('')
  const [term, setTerm] = useState('')
  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timer = setTimeout(() => setTerm(text.trim()), 150)
    return () => clearTimeout(timer)
  }, [text])
  const { data } = useApi(
    term ? `/users?search=${encodeURIComponent(term)}` : '/users?sort=createdAt',
  )
  const pages = session.pages.filter(([, label]) =>
    label.toLowerCase().includes(text.trim().toLowerCase()),
  )
  const items = [
    ...pages.map(([path, label, icon]) => ({ key: path, path, label, icon })),
    ...(data?.users ?? [])
      .slice(0, 7)
      .map((user) => ({ key: user.id, path: at('users', user.id), user })),
  ]
  const at_ = Math.min(index, items.length - 1)
  const open = (item) => {
    onClose()
    if (item) go(item.path)
  }
  return html`<${Dialog} onClose=${onClose}><div class="palette">
    <label class="find"><${Icon} name="search" /><span class="sr">Find a user or a page</span><input id="palette" placeholder="Find a user or a page" value=${text} autocomplete="off"
      ref=${(el) => el && document.activeElement !== el && el.focus()} onInput=${(e) => {
        setText(e.target.value)
        setIndex(0)
      }}
      onKeyDown=${(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          setIndex(
            (at_ + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length),
          )
        }
        if (e.key === 'Enter') open(items[at_])
      }} /></label>
    <ul>${items.map(
      (
        item,
        i,
      ) => html`<li key=${item.key}><button type="button" tabindex="-1" class=${i === at_ ? 'over' : ''} onMouseMove=${() => setIndex(i)} onClick=${() => open(item)}>
      ${item.user ? html`<${Avatar} user=${item.user} /><span><b>${item.user.name || 'No name'}</b><small>${item.user.email}</small></span>` : html`<span class="glyph"><${Icon} name=${item.icon} /></span><span><b>${item.label}</b></span>`}</button></li>`,
    )}
      ${items.length === 0 && html`<li class="muted none">Nobody matches</li>`}</ul></div><//>`
}

function Theme() {
  const root = document.documentElement
  const [theme, setTheme] = useState(root.dataset.theme)
  const next = theme === 'dark' ? 'light' : 'dark'
  return html`<button type="button" class="plain square" aria-label=${`Use the ${next} theme`} title=${`Use the ${next} theme`} onClick=${() => {
    root.dataset.theme = next
    setTheme(next)
    try {
      localStorage.setItem('temenos-theme', next)
    } catch {}
  }}><${Icon} name=${theme === 'dark' ? 'sun' : 'moon'} /></button>`
}

function App() {
  const [session, setSession] = useState(null)
  const [error, setError] = useState(null)
  const [finding, setFinding] = useState(false)
  const { parts, query } = useRoute()
  const refresh = useCallback(
    () =>
      api('/session').then(
        (s) => {
          setSession(s)
          setError(null)
        },
        (e) => setError(e),
      ),
    [],
  )
  useEffect(() => {
    refresh()
    addEventListener('signed-out', refresh)
    return () => removeEventListener('signed-out', refresh)
  }, [])
  const inside = session?.state === 'in'
  useEffect(() => {
    if (!inside) return
    const keys = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setFinding((f) => !f)
      } else if (e.key === '/' && !e.target.closest('input, textarea, select, dialog')) {
        e.preventDefault()
        const field = document.getElementById('find')
        field ? field.focus() : setFinding(true)
      }
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [inside])
  const pages = useMemo(
    () =>
      [
        ['/', 'Overview', 'overview'],
        ['/users', 'Users', 'users'],
        session?.has?.organizations && ['/organizations', 'Organizations', 'building'],
        ['/configuration', 'Configuration', 'sliders'],
      ].filter(Boolean),
    [session],
  )
  if (error) return html`<main class="gate"><${Failed} error=${error} retry=${refresh} /></main>`
  if (!session) return null
  if (!inside) return html`<${Gate} session=${session} refresh=${refresh} />`
  const full = { ...session, pages, refresh }
  const [first = '', id, tab] = parts
  const screen =
    first === 'users' && id
      ? html`<${UserPage} key=${id} session=${full} id=${id} tab=${tab} />`
      : first === 'users'
        ? html`<${Users} session=${full} query=${query} />`
        : first === 'organizations' && id && full.has.organizations
          ? html`<${Organization} key=${id} id=${id} query=${query} />`
          : first === 'organizations' && full.has.organizations
            ? html`<${Organizations} query=${query} />`
            : first === 'configuration'
              ? html`<${Setup} session=${full} />`
              : html`<${Overview} session=${full} />`
  const apple = /Mac|iPhone|iPad/.test(navigator.platform)
  return html`<div class="shell"><aside>
      <a class="brand" href="#/"><span class="mark"><${Icon} name="shield" /></span><b>${session.title}</b></a>
      <button type="button" class="opener" onClick=${() => setFinding(true)}><${Icon} name="search" /><span>Find</span><kbd>${apple ? '⌘K' : 'Ctrl K'}</kbd></button>
      <nav aria-label="Dashboard">${pages.map(([path, label, icon]) => html`<a key=${path} href=${`#${path}`} aria-current=${`/${first}` === path ? 'page' : null}><${Icon} name=${icon} /><span>${label}</span></a>`)}</nav>
      <div class="me"><${Avatar} user=${session.me} /><span><b>${session.me.name || session.me.email}</b><small>${session.me.email}</small></span>
        <${Theme} /><button type="button" class="plain square" aria-label="Sign out" title="Sign out" onClick=${async () => {
          try {
            await call(`${session.authPrefix}/sign-out`, { method: 'POST', body: {} })
          } catch (e) {
            toast(e.message, true)
          }
          refresh()
        }}><${Icon} name="out" /></button></div></aside>
    <main>${screen}</main></div>
    ${finding && html`<${Palette} session=${full} onClose=${() => setFinding(false)} />`}`
}

render(html`<${App} /><${Toasts} />`, document.getElementById('root'))
