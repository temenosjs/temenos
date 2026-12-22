import { CheckIcon } from 'lucide-react'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

export const DropdownMenu = DropdownMenuPrimitive.Root
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger

const item =
  "relative flex min-h-8 cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 text-[13px] leading-5 outline-none data-[disabled]:pointer-events-none data-[highlighted]:bg-accent data-[disabled]:opacity-50 max-md:min-h-10 [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0"

export const DropdownMenuContent = ({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Content>) => (
  <DropdownMenuPrimitive.Portal>
    <DropdownMenuPrimitive.Content
      data-slot="dropdown-menu-content"
      sideOffset={sideOffset}
      collisionPadding={8}
      className={cn(
        'pop z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-[210px] overflow-y-auto rounded-lg border border-input bg-popover p-1 text-foreground shadow-pop',
        className,
      )}
      {...props}
    />
  </DropdownMenuPrimitive.Portal>
)

export const DropdownMenuItem = ({
  className,
  variant = 'default',
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  variant?: 'default' | 'destructive'
}) => (
  <DropdownMenuPrimitive.Item
    data-slot="dropdown-menu-item"
    className={cn(
      item,
      variant === 'destructive' && 'text-destructive data-[highlighted]:bg-destructive/10',
      className,
    )}
    {...props}
  />
)

/** Stays open, so several can be ticked in a row. */
export const DropdownMenuCheckboxItem = ({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) => (
  <DropdownMenuPrimitive.CheckboxItem
    data-slot="dropdown-menu-checkbox-item"
    onSelect={(e) => e.preventDefault()}
    className={cn(item, className)}
    {...props}
  >
    <span className="grid size-4 shrink-0 place-items-center rounded-[4px] border border-input bg-background text-primary-foreground in-data-[state=checked]:border-primary in-data-[state=checked]:bg-primary">
      <DropdownMenuPrimitive.ItemIndicator>
        <CheckIcon className="size-3" strokeWidth={3} />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.CheckboxItem>
)

export const DropdownMenuLabel = ({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Label>) => (
  <DropdownMenuPrimitive.Label
    data-slot="dropdown-menu-label"
    className={cn('px-2.5 pt-2 pb-1 text-muted-foreground text-xs', className)}
    {...props}
  />
)

export const DropdownMenuSeparator = ({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Separator>) => (
  <DropdownMenuPrimitive.Separator
    data-slot="dropdown-menu-separator"
    className={cn('-mx-1 my-1 h-px bg-border', className)}
    {...props}
  />
)
