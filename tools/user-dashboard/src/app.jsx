// The page of the user dashboard. `bun run build:ui` turns it into the files the plugin serves.
import './lib/nonce'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { Avatar, Failed, Icon, onSidebar, toast } from './components/pieces'
import { Button } from './components/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from './components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu'
import { api, at, call, useApi } from './lib/api'
import { go, useRoute } from './lib/route'
import { useStored } from './lib/stored'
import { Access, Authentication, Fields } from './pages/configuration'
import { CreateUser } from './pages/edit'
import { Gate } from './pages/gate'
import { Organization, Organizations } from './pages/organizations'
import { Overview } from './pages/overview'
import { UserPage } from './pages/user'
import { Users } from './pages/users'

const GUIDE = 'https://temenosjs.github.io/temenos/guides/user-dashboard'

function useTheme() {
  const root = document.documentElement
  const [theme, setTheme] = useState(root.dataset.theme)
  const next = theme === 'dark' ? 'light' : 'dark'
  return [
    next,
    () => {
      root.dataset.theme = next
      setTheme(next)
      try {
        localStorage.setItem('temenos-theme', next)
      } catch {}
    },
  ]
}

/** Quick actions: pages, things to do and people, all from the keyboard. */
function Palette({ session, actions, onClose }) {
  const [text, setText] = useState('')
  const [term, setTerm] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setTerm(text.trim()), 150)
    return () => clearTimeout(timer)
  }, [text])
  const [marked, setMarked] = useState('')
  const { data } = useApi(
    term ? `/users?pageSize=7&search=${encodeURIComponent(term)}` : '/users?pageSize=5',
  )
  // the server finds the people, so the list does not filter them again
  const wanted = (label) => label.toLowerCase().includes(text.trim().toLowerCase())
  const things = actions.filter((a) => wanted(a.label))
  const pages = session.pages.filter(([, label]) => wanted(label))
  const people = data?.users ?? []
  // the first one is ready for Enter, also when the people arrive later
  const first = things[0]?.label ?? pages[0]?.[0] ?? String(people[0]?.id ?? '')
  useEffect(() => setMarked(first), [first])
  const open = (run) => () => {
    onClose()
    run()
  }
  return (
    <CommandDialog
      title="Quick actions"
      onClose={onClose}
      shouldFilter={false}
      loop
      value={marked}
      onValueChange={setMarked}
    >
      <CommandInput
        id="palette"
        placeholder="Find a person, a page or an action"
        value={text}
        onValueChange={setText}
      />
      <CommandList>
        <CommandEmpty>Nothing matches</CommandEmpty>
        {things.length > 0 && (
          <CommandGroup heading="Actions">
            {things.map((a) => (
              <CommandItem key={a.label} value={a.label} onSelect={open(a.run)}>
                <Icon name={a.icon} />
                {a.label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {pages.length > 0 && (
          <CommandGroup heading="Pages">
            {pages.map(([path, label, icon]) => (
              <CommandItem key={path} value={path} onSelect={open(() => go(path))}>
                <Icon name={icon} />
                {label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {people.length > 0 && (
          <CommandGroup heading={term ? 'People' : 'Newest people'}>
            {people.map((u) => (
              <CommandItem
                key={u.id}
                value={String(u.id)}
                onSelect={open(() => go(at('users', u.id)))}
              >
                <Avatar user={u} size="small" />
                <span>{u.name || 'No name'}</span>
                <small>{u.email}</small>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  )
}

function App() {
  const [session, setSession] = useState(null)
  const [error, setError] = useState(null)
  const [finding, setFinding] = useState(false)
  const [adding, setAdding] = useState(false)
  const [folded, setFolded] = useStored('temenos-users-sidebar', false)
  const [drawer, setDrawer] = useState(false)
  const [nextTheme, switchTheme] = useTheme()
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
  const search = () => {
    const field = document.getElementById('find')
    field ? field.focus() : setFinding(true)
  }
  useEffect(() => {
    if (!inside) return
    const keys = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setFinding((f) => !f)
      } else if (
        e.key === '/' &&
        !e.target.closest('input, textarea, [role="dialog"], [role="menu"], [role="listbox"]')
      ) {
        e.preventDefault()
        search()
      } else if (e.key === 'Escape') setDrawer(false)
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [inside])
  useEffect(() => setDrawer(false), [parts.join('/')])
  onSidebar(() =>
    matchMedia('(max-width: 860px)').matches ? setDrawer(!drawer) : setFolded(!folded),
  )
  const pages = useMemo(
    () =>
      [
        ['/', 'Overview', 'overview'],
        ['/users', 'User management', 'users'],
        session?.has?.organizations && ['/organizations', 'Organizations', 'building'],
        ['/authentication', 'Authentication', 'lock'],
        ['/permissions', 'Permissions', 'permissions'],
        ['/fields', 'User fields', 'fields'],
      ].filter(Boolean),
    [session],
  )
  if (error)
    return (
      <main className="gate">
        <Failed error={error} retry={refresh} />
      </main>
    )
  if (!session) return null
  if (!inside) return <Gate session={session} refresh={refresh} />
  const full = { ...session, pages, refresh, add: () => setAdding(true) }
  const signOut = async () => {
    try {
      await call(`${session.authPrefix}/sign-out`, { method: 'POST', body: {} })
    } catch (e) {
      toast(e.message, true)
    }
    refresh()
  }
  const openApp = () => {
    location.href = session.appUrl
  }
  const actions = [
    session.can.create && { label: 'Add user', icon: 'compose', run: full.add },
    {
      label: `Use the ${nextTheme} theme`,
      icon: nextTheme === 'dark' ? 'moon' : 'sun',
      run: switchTheme,
    },
    { label: 'Open the app', icon: 'external', run: openApp },
    { label: 'Sign out', icon: 'out', run: signOut },
  ].filter(Boolean)
  const [first = '', id, tab] = parts
  const screens = {
    users: () =>
      id ? (
        <UserPage key={id} session={full} id={id} tab={tab} />
      ) : (
        <Users session={full} query={query} />
      ),
    organizations: () =>
      id ? <Organization key={id} id={id} query={query} /> : <Organizations query={query} />,
    authentication: () => <Authentication session={full} />,
    permissions: () => <Access session={full} />,
    fields: () => <Fields session={full} />,
  }
  const known = pages.some(([path]) => path === `/${first}`)
  const screen = known && first ? screens[first]() : <Overview />
  const apple = /Mac|iPhone|iPad/.test(navigator.platform)
  const link = ([path, label, icon]) => (
    <a key={path} href={`#${path}`} aria-current={`/${first}` === path ? 'page' : null}>
      <Icon name={icon} />
      <span>{label}</span>
    </a>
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
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="max-w-full gap-2 px-1.5 text-foreground">
                  <span className="mark">
                    <Icon name="shield" />
                  </span>
                  <b>{session.title}</b>
                  <Icon name="down" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={openApp}>
                  <Icon name="external" />
                  Open the app
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={signOut}>
                  <Icon name="out" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {session.can.create && (
              <Button size="icon" aria-label="Add user" title="Add user" onClick={full.add}>
                <Icon name="compose" />
              </Button>
            )}
          </div>
          <div className="quick">
            <Button className="h-[30px] px-2" onClick={() => setFinding(true)}>
              <Icon name="zap" />
              <span>Quick actions</span>
              <kbd>{apple ? '⌘K' : 'Ctrl K'}</kbd>
            </Button>
            <Button className="h-[30px] px-2" aria-label="Search" title="Search" onClick={search}>
              <Icon name="search" />
              <kbd>/</kbd>
            </Button>
          </div>
          <nav aria-label="Dashboard">
            <p>General</p>
            {link(pages[0])}
            <a href={session.appUrl}>
              <Icon name="external" />
              <span>Open the app</span>
            </a>
            <a href={GUIDE} target="_blank" rel="noreferrer">
              <Icon name="book" />
              <span>Documentation</span>
            </a>
            <p>Manage</p>
            {pages.slice(1).map(link)}
          </nav>
          <div className="me">
            <a href={`#${at('users', session.me.id)}`}>
              <Avatar user={session.me} />
              <span>
                <b>{session.me.name || session.me.email}</b>
                <small>{session.me.email}</small>
              </span>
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
        <main>{screen}</main>
      </div>
      {finding && <Palette session={full} actions={actions} onClose={() => setFinding(false)} />}
      {adding && <CreateUser session={full} onClose={() => setAdding(false)} />}
    </>
  )
}

createRoot(document.getElementById('root')).render(
  <>
    <App />
    <Toaster position="top-right" expand gap={8} offset={20} mobileOffset={16} />
  </>,
)
