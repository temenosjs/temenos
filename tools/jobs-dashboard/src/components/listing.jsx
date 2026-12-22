import { useTable } from '@tanstack/react-table'
import { useEffect, useState } from 'react'
import { DataTable, features } from '../../../user-dashboard/src/components/data-table'
import { Icon, Pager } from '../../../user-dashboard/src/components/pieces'
import { Button } from '../../../user-dashboard/src/components/ui/button'
import { Checkbox } from '../../../user-dashboard/src/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../user-dashboard/src/components/ui/dropdown-menu'
import { useStored } from '../../../user-dashboard/src/lib/stored'
import { count } from '../../../user-dashboard/src/lib/words'

export const boxes = (label) => ({
  id: 'select',
  size: 34,
  minSize: 34,
  enableResizing: false,
  enableHiding: false,
  meta: { className: 'box' },
  header: ({ table }) => (
    <Checkbox
      aria-label="Select everything on this page"
      checked={table.getIsAllRowsSelected() || (table.getIsSomeRowsSelected() && 'indeterminate')}
      onCheckedChange={(on) => table.toggleAllRowsSelected(on === true)}
    />
  ),
  cell: ({ row }) => (
    <Checkbox
      aria-label={`Select ${label(row.original)}`}
      checked={row.getIsSelected()}
      onCheckedChange={(on) => row.toggleSelected(on === true)}
    />
  ),
})

/** A table whose columns this browser remembers under `name`. A column with `meta.extra` starts hidden. */
export function useListing({ name, columns, rows, getRowId }) {
  const [kept, keep] = useStored(`temenos-jobs-${name}`, {})
  const [start] = useState(() => {
    const free = columns.filter((c) => c.enableHiding !== false)
    const ids = free.map((c) => c.id)
    const known = (kept.order ?? []).filter((id) => ids.includes(id))
    return {
      columnVisibility: Object.fromEntries(
        free.map((c) => [c.id, kept.shown?.[c.id] ?? !c.meta?.extra]),
      ),
      columnOrder: ['select', 'name', ...new Set([...known, ...ids]), 'actions'],
      columnSizing: kept.sizes ?? {},
    }
  })
  const table = useTable({
    features,
    columns,
    data: rows,
    getRowId,
    initialState: start,
    defaultColumn: { minSize: 70, maxSize: 900, enableSorting: false },
    columnResizeMode: 'onChange',
  })
  const { columnVisibility, columnOrder, columnSizing } = table.state
  useEffect(() => {
    keep({ shown: columnVisibility, order: columnOrder, sizes: columnSizing })
  }, [columnVisibility, columnOrder, columnSizing])
  return table
}

/** The rows, with a dark bar for what is selected. */
export function Listing({ table, rows, getRowId, loading, dense, onOpen, actions, start }) {
  const { rowSelection } = table.state
  const chosen = rows.filter((row) => rowSelection[getRowId(row)])
  const clear = () => table.resetRowSelection(true)
  return (
    <>
      <DataTable table={table} loading={loading} dense={dense} onOpen={onOpen} />
      {chosen.length > 0 && (
        <div className="chosen-bar" role="toolbar" aria-label="What is selected">
          <b>{count(chosen.length)} selected</b>
          {actions.map((what) => (
            <Button key={what.name} variant="bar" onClick={() => start(what, chosen, clear)}>
              <Icon name={what.icon} />
              {what.name}
            </Button>
          ))}
          <Button
            variant="bar"
            aria-label="Clear the selection"
            title="Clear the selection"
            onClick={clear}
          >
            <Icon name="x" />
          </Button>
        </div>
      )}
    </>
  )
}

/** Which columns show, and how tight the rows are. */
export function TableMenus({ table, dense, setDense }) {
  const free = table.getAllLeafColumns().filter((c) => c.getCanHide())
  return (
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
          {free.map((c) => (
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
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              table.setColumnSizing({})
              table.setColumnOrder(['select', 'name', ...free.map((c) => c.id), 'actions'])
              table.setColumnVisibility(
                Object.fromEntries(free.map((c) => [c.id, !c.columnDef.meta?.extra])),
              )
            }}
          >
            Reset the columns
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

/** Page numbers when the queue tells how many there are, else only back and forth. */
export function Pages({ total, page, size, shown, more, onPage, onSize }) {
  if (total !== undefined)
    return <Pager data={{ total, page, pageSize: size }} onPage={onPage} onSize={onSize} />
  const from = (page - 1) * size + 1
  return (
    <div className="pager">
      <span>
        {count(from)}-{count(from + shown - 1)}
      </span>
      <nav aria-label="Pages">
        <Button disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <Icon name="left" />
          Previous
        </Button>
        <Button disabled={!more} onClick={() => onPage(page + 1)}>
          Next
          <Icon name="right" />
        </Button>
      </nav>
    </div>
  )
}
