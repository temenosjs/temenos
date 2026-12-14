/** The dashboard's one page: no build step, no external asset, script and style under a CSP nonce. */
export function page(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Temenos devtools: environment</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; --line: #8884; --muted: #888; --bad: #d33; --ok: #2a7; }
  body { font: 14px/1.45 system-ui, sans-serif; margin: 0 auto; max-width: 1100px; padding: 24px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.lead { color: var(--muted); margin: 0 0 16px; }
  h2 { font-size: 15px; margin: 24px 0 8px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border-bottom: 1px solid var(--line); padding: 6px 8px; text-align: left; vertical-align: top; }
  th { font-weight: 600; font-size: 12px; color: var(--muted); }
  code { font: 13px ui-monospace, monospace; }
  .bad { color: var(--bad); } .ok { color: var(--ok); } .muted { color: var(--muted); }
  input, select { font: inherit; padding: 3px 6px; width: 100%; box-sizing: border-box; }
  button { font: inherit; padding: 3px 10px; cursor: pointer; }
  form { display: flex; gap: 6px; align-items: center; margin: 0; }
  #banner { padding: 8px 12px; border-radius: 6px; margin: 12px 0; display: none; }
  #banner.show { display: block; background: #8882; }
</style>
</head>
<body>
<h1>Environment</h1>
<p class="lead">Edits are checked by the app's own schemas and written to <code>.env.local</code> only. Secrets are never shown. The app restarts after a change.</p>
<div id="banner" role="status"></div>
<div id="root">Loading…</div>
<script nonce="${nonce}">
(() => {
  const root = document.getElementById('root')
  const banner = document.getElementById('banner')
  const say = (text, bad) => {
    banner.textContent = text
    banner.className = 'show' + (bad ? ' bad' : '')
  }
  const el = (tag, props, ...children) => {
    const node = document.createElement(tag)
    Object.assign(node, props || {})
    for (const child of children) node.append(child)
    return node
  }
  const send = async (body) => {
    const response = await fetch('api/env', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const answer = await response.json().catch(() => ({ ok: false, message: 'no answer' }))
    if (!answer.ok) return say(answer.message || 'refused', true)
    say(answer.message + (answer.warnings && answer.warnings.length ? ' ' + answer.warnings.join(' ') : ''))
    setTimeout(load, 1200)
  }
  const input = (v) => {
    if (v.type === 'boolean' || v.type === 'enum') {
      const options = v.type === 'boolean' ? ['true', 'false'] : v.values || []
      const select = el('select', { name: 'value' }, el('option', { value: '', textContent: '(choose)' }))
      for (const o of options) select.append(el('option', { value: o, textContent: o, selected: v.value === o }))
      return select
    }
    const field = el('input', { name: 'value', autocomplete: 'off', spellcheck: false })
    if (v.secret) {
      field.type = 'password'
      field.placeholder = v.set ? '•••••• (set): type to replace' : '(unset)'
    } else {
      field.type = v.type === 'number' || v.type === 'integer' ? 'number' : 'text'
      if (v.type === 'integer') field.step = '1'
      if (v.type === 'number') field.step = 'any'
      field.value = v.value ?? ''
      field.placeholder = v.default !== undefined ? 'default ' + JSON.stringify(v.default) : ''
    }
    return field
  }
  const row = (v) => {
    const form = el('form', {}, input(v), el('button', { type: 'submit', textContent: 'Save' }))
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const value = form.elements.value.value
      if (v.secret && value === '') return say('Type a new value to replace ' + v.name + '.', true)
      send({ name: v.name, value })
    })
    const actions = el('td', {}, form)
    if (v.source === '.env.local') {
      const unset = el('button', { type: 'button', textContent: 'Remove from .env.local' })
      unset.addEventListener('click', () => send({ name: v.name, unset: true }))
      actions.append(unset)
    }
    const status = v.valid
      ? el('span', { className: 'ok', textContent: 'ok' })
      : el('span', { className: 'bad', textContent: v.problem || 'invalid' })
    return el('tr', {},
      el('td', {}, el('code', { textContent: v.name }), v.secret ? el('div', { className: 'muted', textContent: 'secret' }) : ''),
      el('td', { textContent: v.type + (v.required ? ', required' : '') }),
      el('td', { className: 'muted', textContent: v.source }),
      el('td', {}, status),
      actions,
    )
  }
  async function load() {
    const response = await fetch('api/env')
    if (!response.ok) return say('Could not read the environment.', true)
    const env = await response.json()
    const owners = [...new Set(env.variables.map((v) => v.owner))]
    root.replaceChildren()
    if (!env.loaded) root.append(el('p', { className: 'bad', textContent: 'The app did not load completely: ' + env.error }))
    for (const owner of owners) {
      const body = el('tbody')
      for (const v of env.variables.filter((x) => x.owner === owner)) body.append(row(v))
      root.append(
        el('h2', { textContent: owner === 'app' ? 'App' : 'Plugin: ' + owner }),
        el('table', {}, el('thead', {}, el('tr', {},
          ...['Name', 'Type', 'Source', 'Status', 'Value'].map((h) => el('th', { textContent: h })))), body),
      )
    }
  }
  load()
})()
</script>
</body>
</html>
`
}
