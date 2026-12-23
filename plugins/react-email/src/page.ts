/** The preview's one page: no build step, no external asset, script and style under a CSP nonce. */
export function page(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Temenos JS: mail preview</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; --line: #8884; --muted: #888; --bad: #d33; --pick: #8882; }
  * { box-sizing: border-box; }
  body { font: 14px/1.45 system-ui, sans-serif; margin: 0; display: grid; grid-template-columns: 260px 1fr; height: 100vh; }
  nav { border-right: 1px solid var(--line); overflow: auto; padding: 16px 0; }
  nav h1 { font-size: 15px; margin: 0 16px 12px; }
  nav button { all: unset; display: block; width: 100%; padding: 6px 16px; cursor: pointer; }
  nav button:hover, nav button[aria-current="true"] { background: var(--pick); }
  nav small, .muted { color: var(--muted); }
  nav small { display: block; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  main { display: grid; grid-template-rows: auto auto 1fr; min-width: 0; height: 100vh; }
  header { padding: 14px 20px 10px; border-bottom: 1px solid var(--line); }
  header h2 { font-size: 17px; margin: 0; overflow-wrap: anywhere; }
  .bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 20px; border-bottom: 1px solid var(--line); }
  .bar button { font: inherit; padding: 3px 10px; cursor: pointer; }
  .bar button[aria-pressed="true"] { font-weight: 600; background: var(--pick); }
  .spacer { flex: 1; }
  .body { display: grid; grid-template-columns: 1fr 320px; min-height: 0; }
  .view { overflow: auto; padding: 16px; display: flex; justify-content: center; background: #8881; }
  iframe { border: 1px solid var(--line); background: #fff; width: 100%; height: 100%; min-height: 480px; }
  iframe.mobile { width: 375px; }
  pre { margin: 0; width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.5 ui-monospace, monospace; }
  aside { border-left: 1px solid var(--line); padding: 12px; display: flex; flex-direction: column; gap: 8px; min-height: 0; }
  aside h3 { font-size: 13px; margin: 0; }
  textarea { flex: 1; font: 12px/1.5 ui-monospace, monospace; resize: none; padding: 8px; min-height: 200px; }
  .problem { color: var(--bad); white-space: pre-wrap; padding: 12px 20px; margin: 0; }
  .empty { padding: 24px; }
  code { font: 13px ui-monospace, monospace; }
  @media (max-width: 900px) { body { grid-template-columns: 1fr; height: auto; } nav { border-right: 0; } main { height: auto; } .body { grid-template-columns: 1fr; } iframe { height: 70vh; } }
</style>
</head>
<body>
<nav><h1>Mail templates</h1><div id="list" class="muted empty">Loading…</div></nav>
<main>
  <header><h2 id="subject">&nbsp;</h2><div class="muted" id="where"></div></header>
  <div class="bar" role="toolbar">
    <button data-view="desktop" aria-pressed="true">Desktop</button>
    <button data-view="mobile" aria-pressed="false">Mobile</button>
    <button data-view="text" aria-pressed="false">Plain text</button>
    <button data-view="html" aria-pressed="false">HTML</button>
    <span class="spacer"></span><span class="muted" id="status"></span>
  </div>
  <div class="body">
    <div class="view" id="view"></div>
    <aside>
      <h3>Props</h3>
      <div class="muted">Made from the template's schema (<code>examples</code>, then <code>default</code>). Edits are kept in this browser.</div>
      <textarea id="props" spellcheck="false" aria-label="Props as JSON"></textarea>
      <div><button id="render">Render</button> <button id="reset">Reset to sample</button></div>
    </aside>
  </div>
</main>
<script nonce="${nonce}">
(() => {
  const $ = (id) => document.getElementById(id)
  const list = $('list'), view = $('view'), props = $('props'), status = $('status')
  let templates = [], current = null, mode = 'desktop', last = null
  const key = (name) => 'tmn-mail:' + name
  const el = (tag, attrs, ...children) => {
    const node = document.createElement(tag)
    Object.assign(node, attrs || {})
    for (const child of children) node.append(child)
    return node
  }
  const problem = (text) => { view.replaceChildren(el('pre', { className: 'problem', textContent: text })) }

  const show = () => {
    if (!last) return
    if (mode === 'text') view.replaceChildren(el('pre', { textContent: last.text || '(no plain-text version)' }))
    else if (mode === 'html') view.replaceChildren(el('pre', { textContent: last.html }))
    else {
      const frame = el('iframe', { title: 'The rendered mail', src: last.frame, className: mode === 'mobile' ? 'mobile' : '' })
      frame.setAttribute('sandbox', '')
      view.replaceChildren(frame)
    }
  }

  const render = async () => {
    if (!current) return
    let parsed
    try { parsed = JSON.parse(props.value) } catch (e) { return problem('The props are not valid JSON: ' + e.message) }
    localStorage.setItem(key(current.name), props.value)
    status.textContent = 'Rendering…'
    const response = await fetch('api/render', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: current.name, props: parsed }),
    }).catch(() => null)
    const answer = response ? await response.json().catch(() => null) : null
    status.textContent = ''
    if (!answer || !answer.ok) { last = null; $('subject').textContent = current.name; return problem((answer && answer.message) || 'tmn dev did not answer.') }
    last = answer
    $('subject').textContent = answer.subject
    show()
  }

  const pick = (template) => {
    current = template
    for (const b of list.querySelectorAll('button')) b.setAttribute('aria-current', String(b.dataset.name === template.name))
    $('where').textContent = template.name + ' · ' + template.file + ' (' + template.export + ')'
    props.value = localStorage.getItem(key(template.name)) || JSON.stringify(template.sample, null, 2)
    history.replaceState(null, '', '#' + encodeURIComponent(template.name))
    render()
  }

  const load = async () => {
    const answer = await fetch('api/templates').then((r) => r.json()).catch(() => null)
    if (!answer || !answer.ok) { list.textContent = ''; return problem((answer && answer.message) || 'tmn dev did not answer.') }
    templates = answer.templates
    list.replaceChildren()
    list.className = ''
    for (const t of templates) {
      const button = el('button', {}, t.name, el('small', { textContent: t.file }))
      button.dataset.name = t.name
      button.addEventListener('click', () => pick(t))
      list.append(button)
    }
    for (const p of answer.problems) list.append(el('div', { className: 'problem', textContent: p.file + ': ' + p.message }))
    if (!templates.length) {
      list.append(el('div', { className: 'muted empty', textContent: 'No templates yet. Export a mailTemplate() from a file named *.mail.tsx under src/.' }))
      return
    }
    const wanted = decodeURIComponent(location.hash.slice(1)) || (current && current.name)
    pick(templates.find((t) => t.name === wanted) || templates[0])
  }

  for (const b of document.querySelectorAll('.bar button')) b.addEventListener('click', () => {
    mode = b.dataset.view
    for (const o of document.querySelectorAll('.bar button')) o.setAttribute('aria-pressed', String(o === b))
    show()
  })
  $('render').addEventListener('click', render)
  $('reset').addEventListener('click', () => {
    if (!current) return
    localStorage.removeItem(key(current.name))
    props.value = JSON.stringify(current.sample, null, 2)
    render()
  })
  props.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') render() })
  new EventSource('api/events').addEventListener('change', load)
  load()
})()
</script>
</body>
</html>`
}
