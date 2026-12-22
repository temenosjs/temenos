import { useEffect, useMemo, useState } from 'react'
import {
  Bar,
  Copy,
  Empty,
  Failed,
  SearchBox,
  Skeleton,
  Title,
} from '../../../user-dashboard/src/components/pieces'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '../../../user-dashboard/src/components/ui/dialog'
import { go } from '../../../user-dashboard/src/lib/route'
import { useStored } from '../../../user-dashboard/src/lib/stored'
import { count } from '../../../user-dashboard/src/lib/words'
import { boxes, Listing, Pages, TableMenus, useListing } from '../components/listing'
import { ActionButtons, Contents, Facts, useActions } from '../components/shared'
import { exactly, firstLine, MESSAGE_ACTIONS, When } from '../lib/jobs'
import { useLive } from '../lib/live'
import { useSearch } from './jobs'

const NOTHING = []
const idOf = (m) => `${m.source}/${m.id}`
const FROM = { broker: 'Message broker', outbox: "This app's outbox" }

function useColumns(canChange, start, open) {
  return useMemo(
    () =>
      [
        canChange && boxes((m) => `${m.name} ${m.id}`),
        {
          id: 'name',
          header: 'Message',
          enableHiding: false,
          meta: { className: 'first' },
          cell: ({ row: { original: m } }) => (
            <button
              type="button"
              className="name cursor-pointer hover:underline"
              onClick={() => open(m)}
            >
              {m.name}
            </button>
          ),
        },
        {
          id: 'error',
          header: 'Error',
          meta: { icon: 'alert', className: 'why', label: 'Error' },
          cell: ({ row }) => (
            <span title={row.original.error}>{firstLine(row.original.error)}</span>
          ),
        },
        {
          id: 'time',
          header: 'Gave up',
          meta: { icon: 'calendar', label: 'Gave up' },
          cell: ({ row }) => <When value={row.original.failedAt} />,
        },
        {
          id: 'tries',
          header: 'Tries',
          meta: { icon: 'retry', label: 'Tries' },
          cell: ({ row }) => count(row.original.attempts),
        },
        {
          id: 'from',
          header: 'From',
          meta: { icon: 'link', label: 'From' },
          cell: ({ row }) => FROM[row.original.source],
        },
        {
          id: 'id',
          header: 'ID',
          meta: { icon: 'number', className: 'id', label: 'ID', extra: true },
          cell: ({ row }) => <code>{row.original.id}</code>,
        },
        canChange && {
          id: 'actions',
          header: 'Actions',
          enableHiding: false,
          enableResizing: false,
          meta: { icon: 'actions', className: 'do' },
          cell: ({ row }) => (
            <ActionButtons actions={MESSAGE_ACTIONS} item={row.original} start={start} />
          ),
        },
      ].filter(Boolean),
    [canChange],
  )
}

function MessageDialog({ message: m, canChange, start, onClose }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined} className="w-[min(680px,calc(100vw-32px))]">
        <DialogTitle>{m.name}</DialogTitle>
        <dl className="facts mb-5 min-[560px]:grid-cols-2">
          <Facts
            facts={[
              ['Gave up', exactly(m.failedAt)],
              ['Tries', count(m.attempts)],
              ['From', FROM[m.source]],
              ['User', m.userId],
              ['Request', m.requestId && <Copy text={m.requestId} label="request" />],
              ['ID', <Copy key="id" text={m.id} label="ID" />],
            ]}
          />
        </dl>
        <Contents item={m} />
        {canChange && (
          <div className="mt-5 flex justify-end gap-2">
            <ActionButtons
              actions={MESSAGE_ACTIONS}
              item={m}
              start={(what, items) => {
                onClose()
                start(what, items)
              }}
              size="default"
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function Messages({ overview, query }) {
  const [size, setSize] = useStored('temenos-jobs-rows', 25)
  const [dense, setDense] = useStored('temenos-jobs-dense', true)
  const [opened, setOpened] = useState(null)
  const [start, dialog] = useActions()
  const { data, error, reload } = useLive('/messages')
  const search = (query.get('search') ?? '').trim().toLowerCase()
  const [text, setText] = useSearch(query, ({ search }) =>
    go('/messages', search ? { search } : undefined),
  )
  // the server sends the latest 200 with their payloads, so the page finds and pages by itself
  const found = useMemo(
    () =>
      (data?.messages ?? NOTHING).filter(
        (m) => !search || JSON.stringify(m).toLowerCase().includes(search),
      ),
    [data, search],
  )
  const page = Math.min(
    Math.max(1, Number.parseInt(query.get('page') ?? '1', 10) || 1),
    Math.max(1, Math.ceil(found.length / size)),
  )
  const rows = useMemo(() => found.slice((page - 1) * size, page * size), [found, page, size])
  const columns = useColumns(overview.canChange, start, setOpened)
  const table = useListing({ name: 'messages', columns, rows, getRowId: idOf })
  useEffect(() => table.resetRowSelection(true), [String(query)])
  const content = () => {
    if (error && !data) return <Failed error={error} retry={reload} />
    if (!data) return <Skeleton rows={8} />
    if (found.length === 0)
      return search ? (
        <Empty title="No message matches">Try another search.</Empty>
      ) : (
        <Empty title="No failed messages">
          An event is here after a listener of this app failed on it every time.
        </Empty>
      )
    return (
      <>
        <Listing
          table={table}
          rows={rows}
          getRowId={idOf}
          dense={dense}
          onOpen={(id) => setOpened(rows.find((m) => idOf(m) === id))}
          actions={MESSAGE_ACTIONS}
          start={start}
        />
        {data.total > data.messages.length && (
          <p className="muted note">
            These are the latest {count(data.messages.length)} of {count(data.total)}.
          </p>
        )}
        <Pages
          total={found.length}
          page={page}
          size={size}
          onSize={setSize}
          onPage={(n) => go('/messages', { ...(search && { search: text }), page: n })}
        />
      </>
    )
  }
  return (
    <>
      <Bar trail={[['General'], ['Failed messages', 'letter']]} />
      <Title
        total={data?.total}
        lead="Events a listener kept failing on. Fix the listener, then send them again."
      >
        Failed messages
      </Title>
      <div className="tools">
        <span className="mr-auto" />
        <SearchBox
          label="Search failed messages"
          placeholder="Search"
          title="Name, ID, error, user, request or payload"
          value={text}
          onChange={setText}
        />
        <TableMenus table={table} dense={dense} setDense={setDense} />
      </div>
      {content()}
      {opened && (
        <MessageDialog
          message={opened}
          canChange={overview.canChange}
          start={start}
          onClose={() => setOpened(null)}
        />
      )}
      {dialog}
    </>
  )
}
