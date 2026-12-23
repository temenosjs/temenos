// The page of the env editor. `bun run build:ui` turns it into the files `tmn dev` serves.
import '../../user-dashboard/src/lib/nonce'
import { PuzzleIcon, RefreshCwIcon, SquareTerminalIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import {
  Bar,
  Empty,
  FormDialog,
  ICONS,
  Icon,
  onSidebar,
  SearchBox,
  Skeleton,
  toast,
} from '../../user-dashboard/src/components/pieces'
import { Button } from '../../user-dashboard/src/components/ui/button'

import { useRoute } from '../../user-dashboard/src/lib/route'
import { useStored } from '../../user-dashboard/src/lib/stored'
import { useTheme } from '../../user-dashboard/src/lib/theme'
import { count, plural } from '../../user-dashboard/src/lib/words'
import { environment } from './api'
import { LOCAL, Variable } from './variable'

Object.assign(ICONS, { env: SquareTerminalIcon, plugin: PuzzleIcon, refresh: RefreshCwIcon })

const GUIDE = 'https://temenosjs.github.io/temenos/guides/devtools'
const NARROW = '(max-width: 860px)'

const LISTS = {
  '': { label: 'All variables', icon: 'list', has: () => true },
  attention: {
    label: 'Needs fixing',
    icon: 'alert',
    has: (v) => !v.valid,
    none: ['Nothing needs fixing', 'Every variable has a value the app accepts.'],
  },
  local: {
    label: `In ${LOCAL}`,
    icon: 'edit',
    has: (v) => v.source === LOCAL,
    none: ['Nothing changed on this computer', `What you save here is written to ${LOCAL}.`],
  },
  secrets: {
    label: 'Secrets',
    icon: 'lock',
    has: (v) => v.secret,
    none: ['No secrets', 'A variable is one when its schema says secret: true.'],
  },
}

const nameOf = (owner) => (owner === 'app' ? 'App' : owner)

const without = (map, names) =>
  Object.fromEntries(Object.entries(map).filter(([name]) => !names.includes(name)))

/** The environment, read again whenever someone comes back from their editor or terminal. */
function useEnvironment() {
  const [env, setEnv] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const turn = useRef(0)
  const load = useCallback(async () => {
    const mine = ++turn.current
    setLoading(true)
    try {
      const answer = await environment()
      if (mine !== turn.current) return
      setEnv(answer)
      setError(null)
    } catch (e) {
      if (mine === turn.current) setError(e)
    }
    if (mine === turn.current) setLoading(false)
  }, [])
  useEffect(() => {
    load()
    addEventListener('focus', load)
    return () => removeEventListener('focus', load)
  }, [load])
  return { env, error, loading, load }
}

const Lost = ({ error }) =>
  error.stopped ? (
    <>
      <code>tmn dev</code> has stopped. Start it again and open the address it prints.
    </>
  ) : (
    <>The environment could not be read: {error.message}</>
  )

function Verdict({ env, children }) {
  const wrong = env.variables.filter((v) => !v.valid)
  const missing = wrong.filter((v) => !v.set).length
  const bad = wrong.length > 0 || !env.loaded
  const title =
    wrong.length === 0
      ? env.loaded
        ? 'Every variable is valid'
        : 'The app did not load'
      : missing === wrong.length
        ? `${plural(missing, 'variable')} ${missing === 1 ? 'needs' : 'need'} a value`
        : `${plural(wrong.length, 'variable')} ${wrong.length === 1 ? 'needs' : 'need'} fixing`
  return (
    <div className="who verdict">
      <span className={bad ? 'glyph bad' : 'glyph ok'}>
        <Icon name={bad ? 'alert' : 'done'} />
      </span>
      <div>
        <h1>{title}</h1>
        <p>
          {wrong.length > 0 && 'The app does not start until then. '}
          Changes are checked first, then saved to <code>{LOCAL}</code>, and the app restarts.
        </p>
      </div>
      {children}
    </div>
  )
}

function App() {
  const { env, error, loading, load } = useEnvironment()
  const [drafts, setDrafts] = useState({})
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(null)
  const [text, setText] = useState('')
  const [folded, setFolded] = useStored('temenos-env-sidebar', false)
  const [drawer, setDrawer] = useState(false)
  const [nextTheme, switchTheme] = useTheme()
  const { parts } = useRoute()
  const here = `/${parts.join('/')}`

  onSidebar(() => (matchMedia(NARROW).matches ? setDrawer(!drawer) : setFolded(!folded)))
  useEffect(() => setDrawer(false), [here])
  useEffect(() => {
    const keys = (e) => {
      if (e.key === '/' && !e.target.closest('input, [role="dialog"], [role="listbox"]')) {
        e.preventDefault()
        document.getElementById('find')?.focus()
      } else if (e.key === 'Escape') setDrawer(false)
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [])

  const wrong = env?.variables.filter((v) => !v.valid).length ?? 0
  const project = env?.project
  useEffect(() => {
    const name = project ? `${project} environment` : 'Environment'
    document.title = wrong > 0 ? `(${wrong}) ${name}` : name
  }, [project, wrong])

  /** `values`: a text sets the variable, null takes it out of the file. */
  const send = async (values) => {
    setBusy(true)
    try {
      const answer = await environment(values)
      const names = Object.keys(values)
      setDrafts((d) => without(d, names))
      setErrors((e) => without(e, names))
      await load()
      return answer
    } finally {
      setBusy(false)
    }
  }
  const save = async (names) => {
    try {
      const { warnings } = await send(Object.fromEntries(names.map((n) => [n, drafts[n]])))
      toast({
        title: names.length === 1 ? `${names[0]} saved` : `${count(names.length)} variables saved`,
        detail: warnings.length > 0 ? warnings.join(' ') : 'The app is restarting.',
      })
    } catch (e) {
      if (e.problems) setErrors((all) => ({ ...all, ...e.problems }))
      else toast({ title: 'Not saved', detail: e.message }, true)
    }
  }
  const remove = async (v) => {
    const { warnings } = await send({ [v.name]: null })
    toast({
      title: `${v.name} removed from ${LOCAL}`,
      detail: warnings.length > 0 ? warnings.join(' ') : 'The app is restarting.',
      actions: v.secret
        ? undefined
        : [
            {
              label: 'Undo',
              run: () => send({ [v.name]: v.value ?? '' }).catch((e) => toast(e.message, true)),
            },
          ],
    })
  }
  const change = (v, value) => {
    setErrors((e) => without(e, [v.name]))
    setDrafts((d) => (value === (v.value ?? '') ? without(d, [v.name]) : { ...d, [v.name]: value }))
  }

  const [first = '', second] = parts
  const list = first === 'from' ? null : LISTS[first]
  const has = first === 'from' ? (v) => v.owner === second : (list?.has ?? (() => false))
  const all = env?.variables ?? []
  const owners = [...new Set(all.map((v) => v.owner))]
  const words = text.trim().toLowerCase()
  const found = all.filter(
    (v) =>
      // a variable someone is typing in stays, whatever the list or the search
      drafts[v.name] !== undefined ||
      (has(v) && (!words || `${v.name} ${v.owner}`.toLowerCase().includes(words))),
  )
  // on the whole list, what stops the app comes first
  const split = first === '' && found.some((v) => !v.valid)
  const groups = [
    ...(split ? [['Needs fixing', found.filter((v) => !v.valid), true]] : []),
    ...owners.map((o) => [
      nameOf(o),
      found.filter((v) => v.owner === o && !(split && !v.valid)),
      false,
    ]),
  ].filter(([, variables]) => variables.length > 0)
  const changed = Object.keys(drafts).filter((name) => all.some((v) => v.name === name))
  const place = first === 'from' ? nameOf(second) : (list?.label ?? 'Not found')
  const icon = first === 'from' ? (second === 'app' ? 'env' : 'plugin') : (list?.icon ?? 'alert')

  const link = (path, label, name, n, bad) => (
    <a key={path} href={`#${path}`} aria-current={here === path ? 'page' : null}>
      <Icon name={name} />
      <span>{label}</span>
      {n > 0 && <span className={bad ? 'tally bad' : 'tally'}>{count(n)}</span>}
    </a>
  )
  const row = (v) => (
    <Variable
      key={v.name}
      v={v}
      draft={drafts[v.name]}
      error={errors[v.name]}
      busy={busy}
      onChange={(value) => change(v, value)}
      onSave={() => save([v.name])}
      onDrop={() => change(v, v.value ?? '')}
      // a secret cannot be put back from here, so that one asks first
      onRemove={() => (v.secret ? setRemoving(v) : remove(v).catch((e) => toast(e.message, true)))}
    />
  )

  return (
    <>
      <div className={`shell${folded ? ' folded' : ''}${drawer ? ' drawer' : ''}`}>
        <button
          type="button"
          className="shade-page"
          aria-label="Close the menu"
          onClick={() => setDrawer(false)}
        />
        <aside>
          <div className="brand">
            <a className="project" href="#/">
              <span className="mark">
                <Icon name="env" />
              </span>
              <b title={project}>{project ?? 'Environment'}</b>
            </a>
            <Button size="icon" aria-label="Read again" title="Read again" onClick={load}>
              <Icon name="refresh" />
            </Button>
          </div>
          <nav aria-label="Dashboard">
            <p>Environment</p>
            {Object.entries(LISTS).map(([key, { label, icon, has }]) =>
              link(`/${key}`, label, icon, all.filter(has).length, key === 'attention'),
            )}
            {owners.length > 0 && <p>Declared by</p>}
            {owners.map((o) =>
              link(
                `/from/${encodeURIComponent(o)}`,
                nameOf(o),
                o === 'app' ? 'env' : 'plugin',
                all.filter((v) => v.owner === o).length,
              ),
            )}
          </nav>
          <div className="me">
            <a href={GUIDE} target="_blank" rel="noreferrer">
              <Icon name="book" />
              <span>Guide</span>
            </a>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Use the ${nextTheme} theme`}
              title={`Use the ${nextTheme} theme`}
              onClick={switchTheme}
            >
              <Icon name={nextTheme === 'dark' ? 'moon' : 'sun'} />
            </Button>
          </div>
        </aside>
        <main className={changed.length > 1 ? 'pending' : ''}>
          <Bar trail={[['Environment'], [place, icon]]} />
          {error && (
            <p className="notice bad" role="alert">
              <Lost error={error} />
            </p>
          )}
          {!env && loading && !error && <Skeleton />}
          {env && (
            <>
              <Verdict env={env}>
                <SearchBox
                  label="Search the variables"
                  placeholder="Search"
                  title="Press / to search"
                  value={text}
                  onChange={setText}
                  className="w-[200px] border-input focus:w-[200px] max-md:text-[13px]"
                />
              </Verdict>
              {/* a wrong variable stops it too, and is said above */}
              {!env.loaded && wrong === 0 && (
                <p className="notice bad" role="alert">
                  Variables may be missing here: {env.error}
                </p>
              )}
              {groups.map(([title, variables, bad]) => (
                <section key={bad ? 'attention' : title} className="group">
                  <h2>
                    {title}
                    <span>{count(variables.length)}</span>
                  </h2>
                  <ul className="variables">{variables.map(row)}</ul>
                </section>
              ))}
              {groups.length === 0 &&
                (words ? (
                  <Empty title="Nothing matches">
                    No variable here has “{text.trim()}” in its name.
                  </Empty>
                ) : first === '' ? (
                  <Empty title="No variables yet">
                    They appear here once the app declares them with defineEnv or uses a plugin that
                    needs some.
                  </Empty>
                ) : (
                  <Empty title={list?.none?.[0] ?? 'There is no such list'}>
                    {list?.none?.[1] ?? <a href="#/">See all variables</a>}
                  </Empty>
                ))}
            </>
          )}
        </main>
      </div>
      {changed.length > 1 && (
        <section className="chosen-bar" aria-label="Changes">
          <b>{plural(changed.length, 'change')}</b>
          <Button
            variant="bar"
            disabled={busy}
            onClick={() => {
              setDrafts({})
              setErrors({})
            }}
          >
            Cancel
          </Button>
          <Button
            variant="bar"
            className="bg-white text-[#17181c] hover:bg-white/85"
            disabled={busy}
            onClick={() => save(changed)}
          >
            Save all
          </Button>
        </section>
      )}
      {removing && (
        <FormDialog
          title={`Remove ${removing.name}?`}
          submit="Remove"
          danger
          onClose={() => setRemoving(null)}
          onSubmit={() => remove(removing)}
        >
          <p>
            This deletes the secret from <code>{LOCAL}</code>. It is not shown here, so keep a copy
            if you still need it.
          </p>
        </FormDialog>
      )}
    </>
  )
}

createRoot(document.getElementById('root')).render(
  <>
    <App />
    <Toaster position="bottom-right" expand gap={8} offset={20} mobileOffset={16} />
  </>,
)
