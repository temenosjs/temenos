import {
  ArrowDownIcon,
  AtSignIcon,
  BanIcon,
  BookOpenIcon,
  Building2Icon,
  CalendarDaysIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotDashedIcon,
  CircleDotIcon,
  CircleUserRoundIcon,
  CopyIcon,
  ExternalLinkIcon,
  HashIcon,
  HouseIcon,
  KeyRoundIcon,
  LaptopIcon,
  Link2Icon,
  ListIcon,
  LockKeyholeIcon,
  LogOutIcon,
  MoonIcon,
  PanelLeftIcon,
  PencilIcon,
  PlusIcon,
  Rows3Icon,
  SearchIcon,
  Settings2Icon,
  ShieldCheckIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  SquareKanbanIcon,
  SquarePenIcon,
  SunIcon,
  Table2Icon,
  ToggleLeftIcon,
  Trash2Icon,
  TypeIcon,
  UserRoundIcon,
  UsersRoundIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react'
import { useState } from 'react'
import { toast as sonner } from 'sonner'
import { cn } from '../lib/utils'
import { count, plural } from '../lib/words'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

/** By name; a page may add its own. */
export const ICONS = {
  actions: CircleDotIcon,
  alert: CircleAlertIcon,
  ban: BanIcon,
  board: SquareKanbanIcon,
  book: BookOpenIcon,
  building: Building2Icon,
  calendar: CalendarDaysIcon,
  check: CheckIcon,
  compose: SquarePenIcon,
  copy: CopyIcon,
  customize: Settings2Icon,
  done: CircleCheckIcon,
  down: ChevronDownIcon,
  edit: PencilIcon,
  external: ExternalLinkIcon,
  fields: Rows3Icon,
  first: ChevronsLeftIcon,
  key: KeyRoundIcon,
  laptop: LaptopIcon,
  last: ChevronsRightIcon,
  left: ChevronLeftIcon,
  link: Link2Icon,
  list: ListIcon,
  lock: LockKeyholeIcon,
  mail: AtSignIcon,
  moon: MoonIcon,
  number: HashIcon,
  out: LogOutIcon,
  overview: HouseIcon,
  panel: PanelLeftIcon,
  permissions: ShieldCheckIcon,
  person: UserRoundIcon,
  phone: SmartphoneIcon,
  plus: PlusIcon,
  right: ChevronRightIcon,
  role: CircleUserRoundIcon,
  search: SearchIcon,
  shield: ShieldIcon,
  sliders: SlidersHorizontalIcon,
  sorted: ArrowDownIcon,
  status: CircleDotDashedIcon,
  sun: SunIcon,
  table: Table2Icon,
  text: TypeIcon,
  toggle: ToggleLeftIcon,
  trash: Trash2Icon,
  users: UsersRoundIcon,
  x: XIcon,
  zap: ZapIcon,
}

export function Icon({ name, ...props }) {
  const Drawing = ICONS[name]
  return <Drawing className="icon" strokeWidth={1.8} aria-hidden="true" {...props} />
}

/** Initials on a colour that follows the id. No picture is loaded: its address is the user's to choose. */
export function Avatar({ user, size = '' }) {
  const text = String(user.name || user.email || '?').trim()
  const words = text.split(/[\s@._-]+/).filter(Boolean)
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : text.slice(0, 2)).toUpperCase()
  let hash = 0
  for (const c of String(user.id ?? user.email ?? text)) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  return (
    <span className={`avatar tone-${hash % 8} ${size}`} aria-hidden="true">
      {initials}
    </span>
  )
}

export const Dot = ({ tone, children }) => <span className={`dot ${tone}`}>{children}</span>

export function Status({ user }) {
  if (user.banned) return <Dot tone="bad">Banned</Dot>
  if (user.emailVerified === false) return <Dot tone="warn">Unverified</Dot>
  return <Dot tone="ok">Active</Dot>
}

export function Copy({ text, label }) {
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
  return (
    <Button
      className="copy h-auto min-h-[30px] font-normal"
      onClick={copy}
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
    >
      <span className="mono">{text}</span>
      <Icon name={done ? 'check' : 'copy'} />
    </Button>
  )
}

export const Empty = ({ title, children }) => (
  <div className="empty">
    <h3>{title}</h3>
    {children && <p>{children}</p>}
  </div>
)

export const Failed = ({ error, retry }) => (
  <div className="empty" role="alert">
    <h3>This did not load</h3>
    <p>{error.message}</p>
    {retry && <Button onClick={retry}>Try again</Button>}
  </div>
)

export const Skeleton = ({ rows = 6 }) => (
  <div className="skeleton" role="status" aria-label="Loading">
    {Array.from({ length: rows }, (_, i) => `row-${i}`).map((key) => (
      <i key={key} />
    ))}
  </div>
)

/** 1 2 3 ... 9: the first, the last and the ones around the current page. */
function pageNumbers(page, pages) {
  const shown = [...new Set([1, page - 1, page, page + 1, pages])].filter(
    (n) => n >= 1 && n <= pages,
  )
  return shown.flatMap((n, i) => (i > 0 && n - shown[i - 1] > 1 ? [`gap-${n}`, n] : [n]))
}

const SIZES = [15, 25, 50, 100]

export const Pager = ({ data, onPage, onSize }) => {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize))
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1
  const step = (label, icon, to, off) => (
    <Button
      size="icon-sm"
      aria-label={label}
      title={label}
      disabled={off}
      onClick={() => onPage(to)}
    >
      <Icon name={icon} />
    </Button>
  )
  return (
    <div className="pager">
      {onSize && (
        <label>
          Rows per page
          <Choice
            id="rows"
            className="h-7 w-auto px-2"
            value={String(data.pageSize)}
            onChange={(n) => onSize(Number(n))}
            options={SIZES.map((n) => [String(n), String(n)])}
          />
        </label>
      )}
      <span>
        {count(from)}-{count(Math.min(data.total, data.page * data.pageSize))} of{' '}
        {plural(data.total, 'row')}
      </span>
      {pages > 1 && (
        <nav aria-label="Pages">
          {step('First page', 'first', 1, data.page <= 1)}
          {step('Previous page', 'left', data.page - 1, data.page <= 1)}
          {pageNumbers(data.page, pages).map((n) =>
            typeof n === 'number' ? (
              <Button
                key={n}
                variant="ghost"
                className="h-7 min-w-7 px-1.5 aria-[current]:font-semibold aria-[current]:text-foreground"
                aria-current={n === data.page ? 'page' : null}
                onClick={() => onPage(n)}
              >
                {count(n)}
              </Button>
            ) : (
              <span key={n} className="gap">
                ...
              </span>
            ),
          )}
          {step('Next page', 'right', data.page + 1, data.page >= pages)}
          {step('Last page', 'last', pages, data.page >= pages)}
        </nav>
      )}
    </div>
  )
}

let toggleSidebar = () => undefined
export const onSidebar = (toggle) => {
  toggleSidebar = toggle
}

/** The line above every page: the sidebar's switch and where this is. */
export const Bar = ({ trail }) => (
  <header className="crumbs">
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Show or hide the sidebar"
      title="Show or hide the sidebar"
      onClick={() => toggleSidebar()}
    >
      <Icon name="panel" />
    </Button>
    <nav aria-label="Where you are">
      <ol>
        {trail.map(([label, icon, href], i) => (
          <li key={label}>
            {href ? (
              <a href={`#${href}`}>{label}</a>
            ) : (
              <span aria-current={i === trail.length - 1 ? 'page' : null}>
                {icon && <Icon name={icon} />}
                {label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  </header>
)

export const Title = ({ children, total, lead }) => (
  <div className="title">
    <h1>
      {children}
      {total !== undefined && <span>{count(total)}</span>}
    </h1>
    {lead && <p>{lead}</p>}
  </div>
)

/** One of a list. `options` are `[value, label]`; the empty value stands for "nothing chosen". */
export function Choice({
  id,
  value,
  onChange,
  options,
  placeholder,
  required,
  disabled,
  className,
}) {
  // the component keeps '' for itself
  const NONE = '__none'
  return (
    <Select
      value={value === '' && options.some(([v]) => v === '') ? NONE : value}
      onValueChange={(v) => onChange(v === NONE ? '' : v)}
      required={required}
      disabled={disabled}
    >
      <SelectTrigger id={id} className={className}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map(([v, label]) => (
          <SelectItem key={v} value={v === '' ? NONE : v}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** `what` is a text, or `{ title, detail, actions: [{ label, run }] }`. */
export function toast(what, bad = false) {
  const { title, detail, actions } = typeof what === 'string' ? { title: what } : what
  sonner.custom(
    (id) => (
      <div className={bad ? 'toast bad' : 'toast'}>
        <Icon name={bad ? 'alert' : 'done'} />
        <div>
          <b>{title}</b>
          {detail && <p>{detail}</p>}
          {actions && (
            <div className="toast-actions">
              {actions.map((a) => (
                <button
                  key={a.label}
                  type="button"
                  onClick={() => {
                    sonner.dismiss(id)
                    a.run()
                  }}
                >
                  {a.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className="toast-close"
          aria-label="Close"
          onClick={() => sonner.dismiss(id)}
        >
          <Icon name="x" />
        </button>
      </div>
    ),
    { duration: bad || actions ? 8000 : 4000 },
  )
}

/** A dialog with a form that sends: the error stays in it, success closes it. */
export function FormDialog({
  title,
  submit,
  danger,
  onSubmit,
  onClose,
  children,
  ready = true,
  wide,
  dismiss = 'Cancel',
}) {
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
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className={wide ? 'w-[min(640px,calc(100vw-32px))]' : ''}
      >
        <DialogTitle>{title}</DialogTitle>
        <form onSubmit={send}>
          <div className="fields">{children}</div>
          {error && (
            <p className="problem" role="alert">
              {error.message}
            </p>
          )}
          <footer className="justify-end">
            <Button onClick={onClose}>{dismiss}</Button>
            <Button
              type="submit"
              variant={danger ? 'destructive' : 'default'}
              disabled={busy || !ready}
            >
              {submit}
            </Button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The search of a list: quiet until it is used. */
export const SearchBox = ({ label, placeholder, value, onChange, title, className }) => (
  <label className="find" htmlFor="find">
    <Icon name="search" />
    <span className="sr">{label}</span>
    <Input
      id="find"
      type="search"
      placeholder={placeholder}
      title={title}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        'h-8 w-[150px] border-transparent bg-transparent pl-[30px] transition-[width] hover:bg-accent focus:w-[230px] focus:bg-background max-[760px]:h-[38px] max-[760px]:w-full max-[760px]:border-input',
        value && 'w-[230px] border-input',
        className,
      )}
    />
  </label>
)
