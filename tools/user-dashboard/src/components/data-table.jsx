import {
  columnOrderingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  flexRender,
  rowSelectionFeature,
  rowSortingFeature,
  tableFeatures,
} from '@tanstack/react-table'
import { useRef, useState } from 'react'
import { cn } from '../lib/utils'
import { Icon } from './pieces'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'

// the server sorts, filters and pages; the table keeps the columns and the selection
export const features = tableFeatures({
  columnOrderingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  rowSelectionFeature,
  rowSortingFeature,
})

/** The order with `name` moved to where `to` is; a column that cannot be hidden keeps its place. */
function moved(table, name, to) {
  const columns = table.getAllLeafColumns()
  const order = columns.map((c) => c.id)
  const stays = columns.filter((c) => !c.getCanHide()).map((c) => c.id)
  if (name === to || stays.includes(name) || stays.includes(to)) return order
  const next = order.filter((id) => id !== name)
  next.splice(order.indexOf(to), 0, name)
  return next
}

function HeadCell({ header, table, last, freeze, drag, grab }) {
  const { column } = header
  const { icon, className } = column.columnDef.meta ?? {}
  const sorted = column.getIsSorted()
  const movable = column.getCanHide()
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
    if (movable && to) table.setColumnOrder(() => moved(table, column.id, to))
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

/** The rows of `table`. A row opens with a click, a column moves and resizes with the mouse or the keyboard. */
export function DataTable({ table, loading, dense, onOpen }) {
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
      over = th && table.getColumn(th.dataset.column)?.getCanHide() ? th.dataset.column : from
      setDrag({ from, over })
    }
    const done = (e) => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', done)
      removeEventListener('pointercancel', done)
      setDrag(null)
      if (!over) return
      dropped.current = true
      if (e.type === 'pointerup') table.setColumnOrder(moved(table, from, over))
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', done)
    addEventListener('pointercancel', done)
  }
  const open = (e, id) =>
    !e.target.closest('a, button, input, label') && !getSelection().toString() && onOpen(id)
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
