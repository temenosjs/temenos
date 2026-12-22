import { CHANGE_HEADER } from './access'

const STYLE = `
:root {
  color-scheme: light;
  --bg: #f7f8fa; --surface: #ffffff; --raised: #ffffff; --hover: #f1f3f7;
  --line: #e4e7ec; --line-strong: #cfd4dd;
  --text: #111318; --muted: #596172;
  --accent: #2952f5; --accent-hover: #1b3fc9; --accent-soft: #eef2ff; --on-accent: #ffffff;
  --ok: #0f7a4d; --ok-soft: #e7f6ee; --warn: #8a5a00; --warn-soft: #fff4dc; --bad: #c22b2b; --bad-soft: #fdecec;
  --shadow: 0 1px 2px #1113180d; --shadow-pop: 0 12px 32px #11131829;
  --radius: 10px; --radius-sm: 7px;
  --sans: Inter, system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0d0f13; --surface: #14171d; --raised: #1a1e26; --hover: #1c2029;
  --line: #252a34; --line-strong: #394050;
  --text: #eceef2; --muted: #a0a8b7;
  --accent: #7c9cff; --accent-hover: #a5bcff; --accent-soft: #1a2347; --on-accent: #0a0c10;
  --ok: #5fd3a0; --ok-soft: #12291f; --warn: #f0c063; --warn-soft: #2c2210; --bad: #ff8b8b; --bad-soft: #331a1c;
  --shadow: 0 1px 2px #0006; --shadow-pop: 0 16px 40px #000a;
}
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 var(--sans); }
  .shell { display: grid; grid-template-columns: 220px minmax(0, 1fr); min-height: 100vh; }
  aside { background: var(--surface); border-right: 1px solid var(--line); padding: 20px 12px; display: flex; flex-direction: column; }
  h1 { font-size: 16px; margin: 0 0 16px; padding: 0 10px; }
  nav { display: flex; flex-direction: column; gap: 2px; }
  nav a {
    display: flex; justify-content: space-between; gap: 12px; padding: 7px 10px; border-radius: var(--radius-sm);
    color: var(--muted); text-decoration: none; white-space: nowrap;
  }
  nav a:hover { background: var(--hover); color: var(--text); }
  nav a[aria-current] { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  .count { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .count.bad { color: var(--bad); }
  .foot { margin-top: auto; padding: 16px 10px 0; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; color: var(--muted); font-size: 12px; }
  .content { padding: 24px 28px 64px; max-width: 1180px; width: 100%; }
  .content h2 { font-size: 20px; line-height: 1.3; margin: 0 0 16px; }
  .content h2 ~ h2 { font-size: 16px; margin: 32px 0 12px; }
  .bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 0 0 12px; min-height: 34px; }
  .bar .space { flex: 1; }
  .table { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; }
  th, td { padding: 10px 14px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
  tr:last-child td { border-bottom: 0; }
  th { font-size: 12px; font-weight: 600; color: var(--muted); white-space: nowrap; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.num a { color: var(--accent); }
  td.num a.bad { color: var(--bad); font-weight: 600; }
  td.act { text-align: right; white-space: nowrap; }
  td.when { white-space: nowrap; }
  .error { color: var(--bad); overflow-wrap: anywhere; min-width: 200px; max-width: 420px; }
  .muted { color: var(--muted); }
  .small { font-size: 12px; }
  .ok { color: var(--ok); }
  .bad { color: var(--bad); }
  code, pre { font: 12.5px/1.5 var(--mono); }
  button, select {
    font: inherit; color: var(--text); background: var(--raised); border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm); padding: 4px 10px;
  }
  button { cursor: pointer; }
  button:hover { background: var(--hover); }
  button:disabled { opacity: .5; cursor: default; }
  button.danger { color: var(--bad); }
  button.sure, button.sure:hover { background: var(--bad); border-color: var(--bad); color: var(--on-accent); }
  button.link { border: 0; background: none; padding: 0; color: var(--accent); text-align: left; }
  button.link:hover { text-decoration: underline; }
  td.act button + button { margin-left: 6px; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .empty { padding: 40px 16px; text-align: center; color: var(--muted); }
  #notice { padding: 9px 14px; border-radius: var(--radius-sm); background: var(--ok-soft); color: var(--ok); margin: 0 0 16px; }
  #notice.bad { background: var(--bad-soft); color: var(--bad); }
  #notice:empty { display: none; }
  dialog {
    color: var(--text); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    box-shadow: var(--shadow-pop); padding: 20px; width: min(720px, calc(100vw - 32px)); max-height: calc(100vh - 48px); overflow: auto;
  }
  dialog::backdrop { background: #0007; }
  dialog h2 { margin: 0 0 12px; font-size: 16px; overflow-wrap: anywhere; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0 0 16px; }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  pre {
    background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 12px; margin: 4px 0 16px;
    white-space: pre-wrap; overflow-wrap: anywhere; max-height: 320px; overflow-y: auto;
  }
  dialog .bar { margin: 0; }
  @media (max-width: 760px) {
    .shell { display: block; }
    aside { border-right: 0; border-bottom: 1px solid var(--line); padding: 12px 12px 8px; }
    h1 { margin-bottom: 8px; }
    nav { flex-direction: row; overflow-x: auto; }
    .foot { flex-direction: row; align-items: center; justify-content: space-between; margin: 0; padding: 8px 10px 0; }
    .content { padding: 16px 12px 48px; }
    /* lists of jobs and messages: one block each, with the buttons in reach */
    .table:has(td.when + td.num) thead, .table td.when + td.num { display: none; }
    .table:has(td.when + td.num) tr { display: flex; flex-wrap: wrap; gap: 4px 12px; padding: 12px 14px; border-bottom: 1px solid var(--line); }
    .table:has(td.when + td.num) tr:last-child { border-bottom: 0; }
    .table:has(td.when + td.num) td { padding: 0; border: 0; }
    .table:has(td.when + td.num) td:first-child, .table:has(td.when + td.num) td.act { flex: 1 0 100%; text-align: left; }
    .table:has(td.when + td.num) td.act { margin-top: 6px; }
    .error { min-width: 0; max-width: none; }
  }
`

const SCRIPT = `
(() => {
  // the system's theme, unless one was picked here (the key is shared with the other dashboards)
  const system = matchMedia('(prefers-color-scheme: dark)')
  const picked = () => { try { return localStorage.getItem('temenos-theme') } catch { return null } }
  const paint = () => {
    const chosen = picked()
    const theme = chosen === 'dark' || chosen === 'light' ? chosen : system.matches ? 'dark' : 'light'
    document.documentElement.dataset.theme = theme
    document.getElementById('theme').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode'
  }
  document.getElementById('theme').addEventListener('click', () => {
    try { localStorage.setItem('temenos-theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark') } catch {}
    paint()
  })
  system.addEventListener('change', paint)
  paint()

  const base = location.pathname.replace(/\\/+$/, '')
  const $ = (id) => document.getElementById(id)
  const main = $('main'), notice = $('notice'), dialog = $('detail')
  const STATES = { failed: 'Failed', waiting: 'Waiting', delayed: 'Delayed', active: 'Running', done: 'Finished' }
  const TITLES = { failed: 'Failed jobs', waiting: 'Waiting jobs', delayed: 'Delayed jobs', active: 'Running jobs', done: 'Finished jobs', messages: 'Failed messages' }
  let overview = null
  let drawing = 0

  const el = (tag, props, ...children) => {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props || {})) {
      if (key.startsWith('aria-')) node.setAttribute(key, value)
      else node[key] = value
    }
    for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child)
    return node
  }
  const say = (text, bad) => {
    notice.textContent = text || ''
    notice.className = bad ? 'bad' : ''
  }
  const plural = (n, one) => n + ' ' + (n === 1 ? one : one + 's')

  async function call(path, body) {
    const response = await fetch(base + '/api/' + path, body === undefined ? {} : {
      method: 'POST',
      headers: { 'content-type': 'application/json', '${CHANGE_HEADER}': '1' },
      body: JSON.stringify(body),
    })
    const answer = await response.json().catch(() => null)
    if (response.ok) return answer
    if (response.status === 401) throw new Error('You are no longer logged in. Log in, then reload this page.')
    if (response.status === 429) throw new Error('Too many requests. The page tries again shortly.')
    throw new Error((answer && answer.message) || 'The server answered ' + response.status + '.')
  }

  const full = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' })
  function ago(value) {
    const seconds = (new Date(value).getTime() - Date.now()) / 1000
    for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]])
      if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
    return relative.format(Math.round(seconds), 'second')
  }
  const when = (value) => value ? el('time', { dateTime: value, title: full(value), textContent: ago(value) }) : el('span', { className: 'muted', textContent: '–' })
  const firstLine = (text) => { const line = String(text || '').split('\\n')[0]; return line.length > 180 ? line.slice(0, 180) + '…' : line }

  /** A button that runs its work once at a time; one that destroys something asks for a second click. */
  function button(text, work, danger) {
    const node = el('button', { type: 'button', textContent: text, className: danger ? 'danger' : '' })
    let timer
    const calm = () => { clearTimeout(timer); node.dataset.sure = ''; node.textContent = text; node.classList.remove('sure') }
    node.addEventListener('click', async () => {
      if (danger && node.dataset.sure !== '1') {
        node.dataset.sure = '1'
        node.textContent = 'Click again to confirm'
        node.classList.add('sure')
        timer = setTimeout(calm, 4000)
        return
      }
      calm()
      node.disabled = true
      try { await work() } catch (error) { say(error.message, true) }
      node.disabled = false
    })
    return node
  }

  const table = (heads, rows) => el('div', { className: 'table' }, el('table', {},
    el('thead', {}, el('tr', {}, heads.map((h) => el('th', { textContent: h.replace(/^#/, ''), className: h[0] === '#' ? 'num' : '' })))),
    el('tbody', {}, rows)))
  const empty = (text) => el('div', { className: 'table empty', textContent: text })
  const cell = (child, className) => el('td', { className: className || '' }, child)
  const number = (value, bad) => cell(value === undefined ? '–' : String(value), 'num' + (value ? (bad ? ' bad' : '') : ' muted'))

  const route = () => {
    const [view, job] = location.hash.slice(1).split('/')
    return { view: view === 'messages' || STATES[view] ? view : 'overview', job: job ? decodeURIComponent(job) : '' }
  }
  const go = (view, job) => { location.hash = view + (job ? '/' + encodeURIComponent(job) : '') }

  const sum = (key) => {
    const known = overview.jobs.filter((j) => j.depth && j.depth[key] !== undefined)
    return known.length ? known.reduce((n, j) => n + j.depth[key], 0) : undefined
  }
  function tabs(current) {
    const link = (view, text, count, bad) => {
      const node = el('a', { href: '#' + view }, text)
      if (count) node.append(el('span', { className: 'count' + (bad ? ' bad' : ''), textContent: count }))
      if (view === current) node.setAttribute('aria-current', 'page')
      return node
    }
    const lists = overview.jobs.some((j) => j.inspectable)
    $('tabs').replaceChildren(
      link('overview', 'Overview'),
      ...(lists ? [
        link('failed', 'Failed', sum('failed'), true),
        link('waiting', 'Waiting', sum('waiting')),
        link('delayed', 'Delayed', sum('delayed')),
        link('active', 'Running', sum('active')),
        link('done', 'Finished'),
      ] : []),
      link('messages', 'Failed messages', overview.failedMessages, true),
    )
  }

  function drawOverview() {
    if (overview.jobs.length === 0) return [empty('This app has no jobs or crons yet.')]
    const crons = overview.jobs.filter((j) => j.cron), out = []
    const linkTo = (j, state) => {
      const count = j.depth && j.depth[state]
      if (!count || !j.inspectable) return number(count, state === 'failed')
      const link = el('a', { href: '#' + state + '/' + encodeURIComponent(j.name), textContent: count, className: state === 'failed' ? 'bad' : '' })
      return cell(link, 'num')
    }
    if (overview.jobs.some((j) => !j.inspectable))
      out.push(el('p', { className: 'muted', textContent: 'This queue does not let anyone list its jobs, so only counts are shown.' }))
    out.push(el('h2', { textContent: 'Jobs' }), table(['Job', '#Failed', '#Waiting', '#Delayed', '#Running'],
      overview.jobs.map((j) => el('tr', {}, cell(el('code', { textContent: j.name })),
        linkTo(j, 'failed'), linkTo(j, 'waiting'), linkTo(j, 'delayed'), linkTo(j, 'active')))))
    if (crons.length) out.push(el('h2', { textContent: 'Crons' }), table(['Cron', 'Schedule', 'Next run', 'Last run', ''],
      crons.map((j) => {
        const last = j.cron.lastRun
        return el('tr', {},
          cell(el('code', { textContent: j.name })),
          cell([el('code', { textContent: j.cron.expression }), el('div', { className: 'muted small', textContent: j.cron.timezone || 'UTC' })]),
          cell(when(j.cron.next), 'when'),
          cell(last ? [el('span', { className: last.outcome === 'ok' ? 'ok' : 'bad', textContent: last.outcome === 'ok' ? 'OK ' : 'Failed ' }), when(last.at),
            last.error ? el('div', { className: 'error', textContent: firstLine(last.error) }) : null] : el('span', { className: 'muted', textContent: 'not known' })),
          cell(overview.canChange ? button('Run now', async () => {
            await call('cron', { name: j.name })
            say(j.name + ' was started.')
            setTimeout(refresh, 800)
          }) : null, 'act'))
      })))
    return out
  }

  async function change(path, action, items, words) {
    const { changed, missed } = await call(path, { action, items })
    const text = plural(changed, path === 'jobs' ? 'job' : 'message') + ' ' + words + '.'
    say(missed ? text + ' ' + missed + ' had already moved on and ' + (missed === 1 ? 'was' : 'were') + ' left alone.' : text, changed === 0)
    if (dialog.open) dialog.close()
    await refresh()
  }
  const ref = (j) => ({ job: j.job, id: j.id })
  const isCron = (name) => overview.jobs.some((j) => j.name === name && j.cron)
  function jobActions(j) {
    if (!overview.canChange) return []
    const out = []
    if (j.state === 'failed') out.push(button('Retry', () => change('jobs', 'retry', [ref(j)], 'will run again')))
    if (j.state === 'delayed') out.push(button('Run now', () => change('jobs', 'retry', [ref(j)], 'will run now')))
    if (j.state === 'failed') out.push(button('Delete', () => change('jobs', 'remove', [ref(j)], 'deleted'), true))
    // the next run of a cron belongs to its schedule
    if (j.state === 'waiting' || (j.state === 'delayed' && !(isCron(j.job) && !j.attempts)))
      out.push(button('Cancel', () => change('jobs', 'remove', [ref(j)], 'cancelled'), true))
    return out
  }

  function show(title, facts, error, payload, hidden, actions) {
    const list = el('dl')
    for (const [name, value] of facts) if (value !== undefined && value !== null && value !== '')
      list.append(el('dt', { textContent: name }), el('dd', {}, value))
    dialog.replaceChildren(
      el('h2', { textContent: title }), list,
      ...(error ? [el('div', { className: 'muted', textContent: 'Error' }), el('pre', { className: 'bad', textContent: error })] : []),
      el('div', { className: 'muted', textContent: 'Payload' }),
      el('pre', { textContent: hidden ? 'Payloads are turned off for this dashboard.' : JSON.stringify(payload === undefined ? null : payload, null, 2) }),
      el('div', { className: 'bar' }, actions, el('span', { className: 'space' }), el('button', { type: 'button', textContent: 'Close', onclick: () => dialog.close() })),
    )
    if (!dialog.open) dialog.showModal()
  }
  async function openJob(ref) {
    try {
      const j = await call('job?job=' + encodeURIComponent(ref.job) + '&id=' + encodeURIComponent(ref.id))
      show(j.job, [
        ['State', STATES[j.state]], ['Id', j.id], ['Key', j.key], ['Tenant', j.tenantId],
        ['Tries', j.attempts + (j.maxAttempts ? ' of ' + j.maxAttempts : '')],
        ['Added', full(j.createdAt)], ['Due', j.runAt && full(j.runAt)],
        ['Last started', j.startedAt && full(j.startedAt)], ['Ended', j.finishedAt && full(j.finishedAt)],
      ], j.error, j.payload, j.hidden, jobActions(j))
    } catch (error) { say(error.message, true) }
  }

  const TIME = { failed: ['Failed', 'finishedAt'], waiting: ['Added', 'createdAt'], delayed: ['Due', 'runAt'], active: ['Started', 'startedAt'], done: ['Finished', 'finishedAt'] }
  let shown = { key: '', pages: 1 }
  async function drawJobs(state, job) {
    const key = state + '/' + job
    if (shown.key !== key) shown = { key, pages: 1 }
    let jobs = [], more = true
    for (let n = 0; n < shown.pages && more; n++) {
      const answer = await call('jobs?state=' + state + '&offset=' + jobs.length + (job ? '&job=' + encodeURIComponent(job) : ''))
      jobs = jobs.concat(answer.jobs)
      more = answer.more
    }
    const filter = el('select', { 'aria-label': 'Job', onchange: (event) => go(state, event.target.value) },
      el('option', { value: '', textContent: 'All jobs' }),
      overview.jobs.map((j) => el('option', { value: j.name, textContent: j.name, selected: j.name === job })))
    const all = state === 'failed' && overview.canChange && jobs.length > 1
      ? button('Retry these ' + jobs.length, () => retryAll(jobs)) : null
    const bar = el('div', { className: 'bar' }, filter, el('span', { className: 'space' }), all)
    if (jobs.length === 0) return [bar, empty({
      failed: 'No failed jobs.', waiting: 'Nothing is waiting.', delayed: 'Nothing is scheduled for later.',
      active: 'Nothing is running right now.', done: 'No finished jobs. Not every queue keeps them.',
    }[state])]
    const [head, field] = TIME[state]
    const rows = jobs.map((j) => el('tr', {},
      cell([el('button', { type: 'button', className: 'link', onclick: () => openJob(j) }, el('code', { textContent: j.job })),
        el('div', { className: 'muted small', textContent: j.key || j.id })]),
      cell(when(j[field]), 'when'),
      number(j.attempts),
      cell(j.error ? el('div', { className: 'error', textContent: firstLine(j.error) }) : j.tenantId ? el('span', { className: 'muted', textContent: 'tenant ' + j.tenantId }) : null),
      cell(jobActions(j), 'act')))
    return [bar, table(['Job', head, '#Tries', state === 'failed' || state === 'delayed' ? 'Error' : '', ''], rows),
      more ? el('p', {}, button('Show more', async () => { shown.pages++; await refresh() })) : null]
  }
  async function retryAll(jobs) {
    let changed = 0
    for (let n = 0; n < jobs.length; n += 100) changed += (await call('jobs', { action: 'retry', items: jobs.slice(n, n + 100).map(ref) })).changed
    say(plural(changed, 'job') + ' will run again.')
    await refresh()
  }

  async function drawMessages() {
    const { messages, total } = await call('messages')
    if (messages.length === 0) return [empty('No failed messages.')]
    const one = (m) => ({ source: m.source, id: m.id })
    const actions = (m) => overview.canChange ? [
      button('Send again', () => change('messages', 'retry', [one(m)], 'will be delivered again')),
      button('Delete', () => change('messages', 'discard', [one(m)], 'deleted'), true),
    ] : []
    const open = (m) => show(m.name, [
      ['From', m.source === 'broker' ? 'the message broker' : 'this app\\'s outbox'], ['Id', m.id],
      ['Tries', m.attempts], ['Gave up', full(m.failedAt)], ['Request', m.requestId], ['User', m.userId],
    ], m.error, m.payload, m.hidden, actions(m))
    return [
      el('div', { className: 'bar' },
        el('span', { className: 'muted', textContent: total > messages.length ? 'The latest ' + messages.length + ' of ' + total : '' }),
        el('span', { className: 'space' }),
        overview.canChange && messages.length > 1 ? button('Send these ' + messages.length + ' again', () => change('messages', 'retry', messages.map(one), 'will be delivered again')) : null),
      table(['Message', 'Gave up', '#Tries', 'Error', ''], messages.map((m) => el('tr', {},
        cell([el('button', { type: 'button', className: 'link', onclick: () => open(m) }, el('code', { textContent: m.name })),
          el('div', { className: 'muted small', textContent: m.source === 'broker' ? 'from the broker' : 'from the outbox' })]),
        cell(when(m.failedAt), 'when'), number(m.attempts),
        cell(el('div', { className: 'error', textContent: firstLine(m.error) })),
        cell(actions(m), 'act')))),
    ]
  }

  async function refresh() {
    const mine = ++drawing
    try {
      const fresh = await call('overview')
      if (mine !== drawing) return
      overview = fresh
      const { view, job } = route()
      const nodes = view === 'overview' ? drawOverview() : view === 'messages' ? await drawMessages() : await drawJobs(view, job)
      if (mine !== drawing) return
      tabs(view)
      main.replaceChildren(...[TITLES[view] ? el('h2', { textContent: TITLES[view] }) : null, ...nodes].filter(Boolean))
      $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString()
      if (stale) { stale = false; say('') }
    } catch (error) {
      if (mine !== drawing) return
      stale = true
      say(error.message, true)
    }
  }
  let stale = false
  addEventListener('hashchange', () => { say(''); refresh() })
  // fresh every 10 s, but never under the hands of someone about to click or read
  setInterval(() => {
    const busy = document.hidden || dialog.open || document.querySelector('[data-sure="1"], button:disabled') ||
      (document.activeElement && document.activeElement.tagName === 'SELECT')
    if (!busy) refresh()
  }, 10000)
  refresh()
})()
`

/** The dashboard's one page: no build step, no external asset, script and style under a CSP nonce. */
export function page(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Jobs</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<div class="shell">
<aside>
<h1>Jobs</h1>
<nav id="tabs" aria-label="Views"></nav>
<div class="foot"><span id="updated"></span><button type="button" id="theme">Dark mode</button></div>
</aside>
<div class="content">
<div id="notice" role="status"></div>
<main id="main"><div class="empty">Loading…</div></main>
</div>
</div>
<dialog id="detail" aria-label="Details"></dialog>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`
}
