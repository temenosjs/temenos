import {
  columnOrderingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  flexRender,
  rowSelectionFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Avatar,
  Bar,
  Empty,
  Failed,
  Icon,
  Pager,
  SearchBox,
  Skeleton,
  Status,
  Title,
  toast,
} from '../components/pieces'
import { Button } from '../components/ui/button'
import { Checkbox } from '../components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table'
import { actionOn, at, PREFIX, Refused, save, useApi } from '../lib/api'
import { go } from '../lib/route'
import { useStored } from '../lib/stored'
import { cn } from '../lib/utils'
import { ago, iconOf, joined, nameOf, plural, rolesOf, Value, When } from '../lib/words'
import { Board } from './board'
import { Chosen } from './chosen'
import { EditUser } from './edit'
import { Ask } from './user'

const VIEWS = [
  ['table', 'Table'],
  ['board', 'Board'],
  ['list', 'List'],
]

function Cell({ field, user, exact }) {
  const value = user[field.name]
  if (field.name === 'role') return rolesOf(user).join(', ') || <span className="muted">None</span>
  if (field.name === 'twoFactorEnabled')
    return <span className={value ? 'mark-on' : 'muted'}>{value ? 'Enabled' : 'Off'}</span>
  if (field.type === 'date' && value)
    return exact ? <time title={ago(value)}>{joined(value)}</time> : <When value={value} />
  return <Value value={value} type={field.type} />
}

// --- the table

// the server sorts, filters and pages; the table keeps the columns and the selection
const features = tableFeatures({
  columnOrderingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  rowSelectionFeature,
  rowSortingFeature,
})
const NOBODY = []
const FIXED = ['select', 'name', 'actions']
const USUAL = ['email', 'role', 'status', 'createdAt', 'twoFactorEnabled']

/** `name` moved to where `to` is; the box, the name and the actions keep their places. */
function moved(order, name, to) {
  if (name === to || FIXED.includes(name) || FIXED.includes(to)) return order
  const next = order.filter((id) => id !== name)
  next.splice(order.indexOf(to), 0, name)
  return next
}

function useColumns({ session, exact, ask }) {
  return useMemo(() => {
    const { can } = session
    const mine = (u) => String(u.id) === session.me.id
    const canEdit = can.update || can.email || can.role
    const others = session.fields
      .filter((f) => !['name', 'email', 'image', 'emailVerified', 'banned'].includes(f.name))
      .map((f) => ({
        id: f.name,
        accessorFn: (u) => u[f.name],
        header: nameOf(f),
        sortDescFirst: f.type === 'date' || f.type === 'number',
        meta: { icon: iconOf(f), label: nameOf(f) },
        cell: ({ row }) => <Cell field={f} user={row.original} exact={exact} />,
      }))
    const status = {
      id: 'status',
      header: 'Status',
      enableSorting: false,
      meta: { icon: 'status', className: 'state' },
      cell: ({ row }) => <Status user={row.original} />,
    }
    // as people look for them; then the app's own fields
    const first = ['role', 'status', 'createdAt', 'twoFactorEnabled']
    const rank = (c) => (first.includes(c.id) ? first.indexOf(c.id) : first.length)
    return [
      (can.ban || can.revoke || can.delete) && {
        id: 'select',
        size: 34,
        minSize: 34,
        enableResizing: false,
        enableHiding: false,
        meta: { className: 'box' },
        header: ({ table }) => (
          <Checkbox
            aria-label="Select every user on this page"
            checked={
              table.getIsAllRowsSelected() || (table.getIsSomeRowsSelected() && 'indeterminate')
            }
            onCheckedChange={(on) => table.toggleAllRowsSelected(on === true)}
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            aria-label={`Select ${row.original.name || row.original.email}`}
            checked={row.getIsSelected()}
            onCheckedChange={(on) => row.toggleSelected(on === true)}
          />
        ),
      },
      {
        id: 'name',
        accessorFn: (u) => u.name,
        header: 'Full name',
        enableHiding: false,
        sortDescFirst: false,
        meta: { className: 'first' },
        cell: ({ row: { original: u } }) => (
          <a className="person" href={`#${at('users', u.id)}`}>
            <Avatar user={u} size="small" />
            <span>
              <b>{u.name || 'No name'}</b>
              <small>{u.email}</small>
            </span>
          </a>
        ),
      },
      {
        id: 'email',
        accessorFn: (u) => u.email,
        header: 'Email',
        sortDescFirst: false,
        meta: { icon: 'mail', className: 'mail' },
        cell: ({ row }) => <a href={`mailto:${row.original.email}`}>{row.original.email}</a>,
      },
      ...[status, ...others].sort((a, b) => rank(a) - rank(b)),
      (canEdit || can.delete) && {
        id: 'actions',
        header: 'Actions',
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        meta: { icon: 'actions', className: 'do' },
        cell: ({ row: { original: u } }) => (
          <>
            {canEdit && (
              <Button size="xs" className="max-[760px]:h-8" onClick={() => ask({ edit: u })}>
                <Icon name="edit" />
                Edit
              </Button>
            )}
            {can.delete && (
              <Button
                size="xs"
                className="max-[760px]:h-8"
                disabled={mine(u)}
                title={mine(u) ? 'You cannot delete your own account here' : undefined}
                onClick={() => ask({ remove: u })}
              >
                <Icon name="trash" />
                Delete
              </Button>
            )}
          </>
        ),
      },
    ].filter(Boolean)
  }, [session.fields, session.can, session.me.id, exact, ask])
}

function HeadCell({ header, table, last, freeze, drag, grab }) {
  const { column } = header
  const { icon, className } = column.columnDef.meta ?? {}
  const sorted = column.getIsSorted()
  const movable = !FIXED.includes(column.id)
  // the same with the keyboard: Alt and an arrow moves the column, with Shift it changes the width
  const keys = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    if (!step || !e.altKey) return
    e.preventDefault()
    if (e.shiftKey) {
      if (!column.getCanResize()) return
      freeze()
      table.setColumnSizing((sizes) => ({
        ...sizes,
        [column.id]: Math.max(70, (sizes[column.id] ?? 150) + step * 20),
      }))
      return
    }
    const shown = table.getVisibleLeafColumns().map((c) => c.id)
    const to = shown[shown.indexOf(column.id) + step]
    if (movable && to)
      table.setColumnOrder(() =>
        moved(
          table.getAllLeafColumns().map((c) => c.id),
          column.id,
          to,
        ),
      )
  }
  const text = (
    <>
      {icon && <Icon name={icon} />}
      {flexRender(column.columnDef.header, header.getContext())}
    </>
  )
  return (
    <TableHead
      data-column={column.id}
      className={cn(
        className,
        drag?.from === column.id && 'held',
        drag?.over === column.id && drag.from !== column.id && 'over',
      )}
      onPointerDown={movable ? (e) => grab(e, column.id) : undefined}
      aria-sort={
        column.getCanSort() ? { asc: 'ascending', desc: 'descending' }[sorted] || 'none' : undefined
      }
    >
      {column.getCanSort() ? (
        <button
          type="button"
          className="head"
          onClick={() => column.toggleSorting()}
          onKeyDown={keys}
          title={movable ? 'Click to sort, drag to move' : 'Click to sort'}
        >
          {text}
          <span className={sorted ? `sort ${sorted}` : 'sort off'}>
            <Icon name="sorted" />
          </span>
        </button>
      ) : (
        <span className="head">{text}</span>
      )}
      {column.getCanResize() && !last && (
        // biome-ignore lint/a11y/noStaticElementInteractions: the keyboard has Alt+Shift+arrow on the heading
        <span
          className={column.getIsResizing() ? 'grip active' : 'grip'}
          title="Drag to change the width, double-click to reset"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={() => table.resetColumnSizing(true)}
          onMouseDown={(e) => {
            // or the drag selects the text of the table
            e.preventDefault()
            freeze()
            header.getResizeHandler()(e)
          }}
          onTouchStart={(e) => {
            freeze()
            header.getResizeHandler()(e)
          }}
        />
      )}
    </TableHead>
  )
}

function UsersTable({ table, loading, dense }) {
  const box = useRef(null)
  const [drag, setDrag] = useState(null)
  const dropped = useRef(false)
  const columns = table.getVisibleLeafColumns()
  const sized = Object.keys(table.state.columnSizing).length > 0
  // the browser fits the columns until one is resized; from then on every width is a number
  const freeze = () => {
    if (Object.keys(table.store.state.columnSizing).length > 0) return
    const now = {}
    for (const th of box.current.querySelectorAll('th[data-column]'))
      now[th.dataset.column] = Math.round(th.getBoundingClientRect().width)
    table.setColumnSizing(now)
  }
  // a heading that is pulled to another one takes its place; the click that ends it does not sort
  const grab = (event, from) => {
    dropped.current = false
    if (event.button !== 0 || event.pointerType === 'touch') return
    let over = null
    const move = (e) => {
      if (!over && Math.abs(e.clientX - event.clientX) < 6) return
      const th = document
        .elementsFromPoint(e.clientX, event.clientY)
        .find((el) => el.matches('th[data-column]'))
      over = th && !FIXED.includes(th.dataset.column) ? th.dataset.column : from
      setDrag({ from, over })
    }
    const done = (e) => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', done)
      removeEventListener('pointercancel', done)
      setDrag(null)
      if (!over) return
      dropped.current = true
      if (e.type === 'pointerup')
        table.setColumnOrder(
          moved(
            table.getAllLeafColumns().map((c) => c.id),
            from,
            over,
          ),
        )
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', done)
    addEventListener('pointercancel', done)
  }
  const open = (e, id) =>
    !e.target.closest('a, button, input, label') &&
    !getSelection().toString() &&
    go(at('users', id))
  return (
    <div ref={box}>
      <Table
        frame={[loading && 'busy', dense && 'dense'].filter(Boolean).join(' ')}
        className={sized ? 'list sized' : 'list'}
        style={sized ? { '--wide': `${table.getTotalSize()}px` } : undefined}
      >
        {sized && (
          <colgroup>
            {columns.map((c, i) => (
              // the last column takes what is left
              <col
                key={c.id}
                style={i === columns.length - 1 ? undefined : { width: `${c.getSize()}px` }}
              />
            ))}
          </colgroup>
        )}
        <TableHeader
          onClickCapture={(e) => {
            if (!dropped.current) return
            dropped.current = false
            e.stopPropagation()
          }}
        >
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header, i) => (
                <HeadCell
                  key={header.id}
                  header={header}
                  table={table}
                  last={i === group.headers.length - 1}
                  freeze={freeze}
                  drag={drag}
                  grab={grab}
                />
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow
              key={row.id}
              data-state={row.getIsSelected() ? 'selected' : undefined}
              onClick={(e) => open(e, row.id)}
            >
              {row.getVisibleCells().map((cell) => {
                const { className, label } = cell.column.columnDef.meta ?? {}
                return (
                  <TableCell key={cell.id} className={className} data-label={label}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                )
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

const UsersList = ({ users, loading }) => (
  <ul className={loading ? 'people busy' : 'people'}>
    {users.map((u) => (
      <li key={u.id}>
        <a href={`#${at('users', u.id)}`}>
          <Avatar user={u} />
          <span>
            <b>{u.name || 'No name'}</b>
            <small>{u.email}</small>
          </span>
          <em>{rolesOf(u).join(', ')}</em>
          <Status user={u} />
          {u.createdAt && <When value={u.createdAt} />}
        </a>
      </li>
    ))}
  </ul>
)

// --- filters

const choicesOf = (f, session) => {
  if (f.type !== 'boolean')
    return (f.name === 'role' ? session.roles.suggested : f.choices).map((c) => [c, c])
  // a column that may be empty has no reliable "no"
  return f.required
    ? [
        ['true', 'Yes'],
        ['false', 'No'],
      ]
    : [['true', 'Yes']]
}

function Filters({ session, query, change, filtering, clear }) {
  const [pinned, setPinned] = useState([])
  const filters = session.fields.filter(
    (f) => f.filter && (f.name !== 'role' || session.roles.suggested.length > 0),
  )
  if (filters.length === 0) return null
  const usual = [
    'role',
    filters.some((f) => f.name === 'twoFactorEnabled') ? 'twoFactorEnabled' : 'emailVerified',
  ]
  const pills = filters.filter(
    (f) => usual.includes(f.name) || pinned.includes(f.name) || query.get(`is.${f.name}`),
  )
  const more = filters.filter((f) => !pills.includes(f))
  return (
    <div className="chips">
      {pills.map((f) => {
        const value = query.get(`is.${f.name}`)
        const choices = choicesOf(f, session)
        const label = choices.find(([v]) => v === value)?.[1] ?? value
        const pick = (v) => change({ [`is.${f.name}`]: v })
        return (
          <DropdownMenu key={f.name} modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                className={cn(
                  'h-7 rounded-full text-muted-foreground',
                  value && 'border-input bg-accent text-foreground',
                )}
              >
                <Icon name={iconOf(f)} />
                {value ? (
                  <span>
                    {nameOf(f)}: <b>{label}</b>
                  </span>
                ) : (
                  nameOf(f)
                )}
                <Icon name="down" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {choices.map(([v, text]) => (
                <DropdownMenuItem
                  key={v}
                  className="justify-between"
                  aria-current={v === value ? 'true' : undefined}
                  onSelect={() => pick(v === value ? '' : v)}
                >
                  {text}
                  {v === value && <Icon name="check" />}
                </DropdownMenuItem>
              ))}
              {value && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-muted-foreground" onSelect={() => pick('')}>
                    Clear
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )
      })}
      {more.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost">
              <Icon name="plus" />
              Add filter
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {more.map((f) => (
              <DropdownMenuItem key={f.name} onSelect={() => setPinned([...pinned, f.name])}>
                <Icon name={iconOf(f)} />
                {nameOf(f)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {filtering && (
        <Button
          variant="ghost"
          onClick={() => {
            setPinned([])
            clear()
          }}
        >
          Clear all
        </Button>
      )}
    </div>
  )
}

// --- the page

export function Users({ session, query }) {
  const [kept, keep] = useStored('temenos-users-columns', {})
  const [size, setSize] = useStored('temenos-users-rows', 15)
  const [dense, setDense] = useStored('temenos-users-dense', true)
  const [exact, setExact] = useStored('temenos-users-exact', true)
  const [asking, setAsking] = useState(null)
  const [turn, setTurn] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [text, setText] = useState(query.get('search') ?? '')
  const { can } = session
  const board = session.roles.suggested.length > 0
  const view = VIEWS.some(([v]) => v === query.get('view')) ? query.get('view') : 'table'
  const ask = new URLSearchParams(query)
  ask.delete('view')
  const listed = new URLSearchParams(ask)
  listed.set('pageSize', size)
  const { data, error, loading, reload } = useApi(`/users?${listed}`)
  const users = data?.users ?? NOBODY

  const change = (values) => {
    const next = new URLSearchParams(query)
    next.delete('page')
    for (const [k, v] of Object.entries(values))
      v === '' || v === null ? next.delete(k) : next.set(k, v)
    go('/users', next)
  }
  const columns = useColumns({ session, exact, ask: setAsking })
  const [usual] = useState(() => {
    const ids = columns.map((c) => c.id)
    const known = (kept.order ?? []).filter((id) => ids.includes(id) && !FIXED.includes(id))
    const middle = ids.filter((id) => !FIXED.includes(id) && !known.includes(id))
    return {
      columnVisibility: Object.fromEntries(
        ids
          .filter((id) => !FIXED.includes(id))
          .map((id) => [id, kept.shown?.[id] ?? USUAL.includes(id)]),
      ),
      columnOrder: ['select', 'name', ...known, ...middle, 'actions'],
      columnSizing: kept.sizes ?? {},
    }
  })
  const sorting = useMemo(
    () => [{ id: query.get('sort') ?? 'createdAt', desc: query.get('direction') !== 'asc' }],
    [query],
  )
  const table = useTable({
    features,
    columns,
    data: users,
    getRowId: (u) => String(u.id),
    initialState: usual,
    state: { sorting },
    defaultColumn: { minSize: 70, maxSize: 900 },
    manualSorting: true,
    enableSortingRemoval: false,
    enableMultiSort: false,
    columnResizeMode: 'onChange',
    onSortingChange: (update) => {
      const [next] = typeof update === 'function' ? update(sorting) : update
      if (next) change({ sort: next.id, direction: next.desc ? 'desc' : 'asc' })
    },
  })
  const { columnVisibility, columnOrder, columnSizing, rowSelection } = table.state
  useEffect(() => {
    keep({ shown: columnVisibility, order: columnOrder, sizes: columnSizing })
  }, [columnVisibility, columnOrder, columnSizing])
  const unselect = () => table.resetRowSelection(true)
  // a selection is about the rows on the screen
  useEffect(unselect, [query])
  const chosen = users.filter((u) => rowSelection[u.id])
  const refresh = () => {
    unselect()
    setTurn((n) => n + 1)
    reload()
  }

  // typing waits a moment; the address follows
  useEffect(() => {
    if (text === (query.get('search') ?? '')) return
    const timer = setTimeout(() => change({ search: text }), 250)
    return () => clearTimeout(timer)
  }, [text])
  const filtering = [...query.keys()].some((k) => k === 'search' || k.startsWith('is.'))

  const exportList = async () => {
    setExporting(true)
    try {
      const response = await fetch(`${PREFIX}/api/users.csv?${ask}`, {
        headers: { 'x-dashboard': '1' },
      })
      if (!response.ok) throw new Refused(response.status, await response.json().catch(() => null))
      save(await response.blob(), `users-${new Date().toISOString().slice(0, 10)}.csv`)
      toast({
        title: 'Users exported',
        detail: `${plural(data?.total ?? 0, 'user')}${filtering ? ' that match your filters' : ''}, as a CSV file.`,
      })
    } catch (e) {
      toast(e.message, true)
    }
    setExporting(false)
  }

  const content = () => {
    if (error) return <Failed error={error} retry={reload} />
    if (!data) return <Skeleton rows={12} />
    if (users.length === 0)
      return filtering ? (
        <Empty title="Nobody matches">Try another search, or clear the filters.</Empty>
      ) : (
        <Empty title="No users yet">People appear here as they sign up.</Empty>
      )
    if (view === 'board' && board)
      return <Board session={session} query={ask} turn={turn} refresh={refresh} />
    return (
      <>
        {view === 'list' ? (
          <UsersList users={users} loading={loading} />
        ) : (
          <UsersTable table={table} loading={loading} dense={dense} />
        )}
        <Pager
          data={data}
          onSize={(n) => {
            setSize(n)
            change({})
          }}
          onPage={(page) => {
            const next = new URLSearchParams(query)
            next.set('page', page)
            go('/users', next)
          }}
        />
      </>
    )
  }

  return (
    <>
      <Bar trail={[['Manage'], ['User management', 'users']]} />
      <Title
        total={data?.total}
        lead="Find the people who use your app, change their details and decide what they may do."
      >
        User management
      </Title>
      <div className="tools">
        <fieldset className="views" aria-label="View">
          {VIEWS.filter(([v]) => v !== 'board' || board).map(([v, label]) => (
            <Button
              key={v}
              variant="ghost"
              aria-pressed={v === view}
              onClick={() => change({ view: v === 'table' ? '' : v })}
            >
              <Icon name={v} />
              {label}
            </Button>
          ))}
        </fieldset>
        <SearchBox
          label="Search users"
          placeholder="Search"
          title={`Name, email${session.fields.some((f) => f.name === 'username') ? ', username' : ''} or ID`}
          value={text}
          onChange={setText}
        />
        {view === 'table' && (
          <>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="short" aria-label="Hide columns">
                  <Icon name="sliders" />
                  <span>Hide</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>Columns</DropdownMenuLabel>
                {table
                  .getAllLeafColumns()
                  .filter((c) => c.getCanHide())
                  .map((c) => (
                    <DropdownMenuCheckboxItem
                      key={c.id}
                      checked={c.getIsVisible()}
                      onCheckedChange={(on) => c.toggleVisibility(on)}
                    >
                      {c.columnDef.header}
                    </DropdownMenuCheckboxItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="short" aria-label="Customize the table">
                  <Icon name="customize" />
                  <span>Customize</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuCheckboxItem checked={dense} onCheckedChange={setDense}>
                  Compact rows
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem checked={exact} onCheckedChange={setExact}>
                  Exact dates and times
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    const ids = columns.map((c) => c.id)
                    table.setColumnSizing({})
                    table.setColumnOrder(ids)
                    table.setColumnVisibility(
                      Object.fromEntries(
                        ids
                          .filter((id) => !FIXED.includes(id))
                          .map((id) => [id, USUAL.includes(id)]),
                      ),
                    )
                  }}
                >
                  Reset the columns
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
        <Button disabled={exporting || !data?.total} onClick={exportList}>
          {exporting ? 'Exporting' : 'Export'}
        </Button>
        {can.create && (
          <Button onClick={() => session.add()}>
            Add user
            <Icon name="plus" />
          </Button>
        )}
      </div>
      <Filters
        session={session}
        query={query}
        change={change}
        filtering={filtering}
        clear={() => {
          setText('')
          go('/users', view === 'table' ? undefined : { view })
        }}
      />
      {content()}
      {chosen.length > 0 && (
        <Chosen session={session} users={chosen} clear={unselect} reload={refresh} />
      )}
      {asking?.edit && (
        <EditUser
          session={session}
          user={asking.edit}
          reload={refresh}
          onClose={() => setAsking(null)}
        />
      )}
      {asking?.remove && (
        <Ask
          what="delete"
          session={session}
          user={asking.remove}
          action={actionOn(asking.remove.id)}
          reload={refresh}
          onDeleted={refresh}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  )
}
