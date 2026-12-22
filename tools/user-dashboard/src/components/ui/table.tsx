import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

/** `frame` is for the box around it, which scrolls when the table is wider. */
export const Table = ({
  className,
  frame,
  ...props
}: ComponentProps<'table'> & { frame?: string }) => (
  <div data-slot="table-container" className={cn('table-box', frame)}>
    <table data-slot="table" className={className} {...props} />
  </div>
)
export const TableHeader = (props: ComponentProps<'thead'>) => (
  <thead data-slot="table-header" {...props} />
)
export const TableBody = (props: ComponentProps<'tbody'>) => (
  <tbody data-slot="table-body" {...props} />
)
export const TableRow = (props: ComponentProps<'tr'>) => <tr data-slot="table-row" {...props} />
export const TableHead = (props: ComponentProps<'th'>) => <th data-slot="table-head" {...props} />
export const TableCell = (props: ComponentProps<'td'>) => <td data-slot="table-cell" {...props} />
