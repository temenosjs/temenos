import { Command as CommandPrimitive } from 'cmdk'
import { SearchIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'
import { Dialog, DialogContent, DialogTitle } from './dialog'

export const CommandDialog = ({
  title,
  onClose,
  children,
  ...props
}: ComponentProps<typeof CommandPrimitive> & { title: string; onClose: () => void }) => (
  <Dialog open onOpenChange={(open) => !open && onClose()}>
    <DialogContent
      close={false}
      aria-describedby={undefined}
      className="top-[12vh] w-[min(540px,calc(100vw-32px))] translate-y-0 overflow-hidden p-0"
    >
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <CommandPrimitive data-slot="command" className="flex flex-col" {...props}>
        {children}
      </CommandPrimitive>
    </DialogContent>
  </Dialog>
)

export const CommandInput = ({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Input>) => (
  <div className="flex items-center gap-2.5 border-border border-b px-4">
    <SearchIcon className="size-[15px] shrink-0 text-muted-foreground" />
    <CommandPrimitive.Input
      data-slot="command-input"
      className={cn(
        'h-12 w-full bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground max-md:text-base',
        className,
      )}
      {...props}
    />
  </div>
)

export const CommandList = ({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.List>) => (
  <CommandPrimitive.List
    data-slot="command-list"
    className={cn('max-h-[56vh] scroll-py-1.5 overflow-y-auto p-1.5', className)}
    {...props}
  />
)

export const CommandEmpty = (props: ComponentProps<typeof CommandPrimitive.Empty>) => (
  <CommandPrimitive.Empty className="p-5 text-center text-muted-foreground" {...props} />
)

export const CommandGroup = ({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Group>) => (
  <CommandPrimitive.Group
    data-slot="command-group"
    className={cn(
      '[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:text-xs',
      className,
    )}
    {...props}
  />
)

export const CommandItem = ({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Item>) => (
  <CommandPrimitive.Item
    data-slot="command-item"
    className={cn(
      "flex min-h-[34px] cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 text-[13px] outline-none data-[selected=true]:bg-accent [&>svg:not([class*='size-'])]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
      className,
    )}
    {...props}
  />
)
