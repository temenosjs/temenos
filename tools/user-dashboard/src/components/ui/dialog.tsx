import { XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

export const Dialog = DialogPrimitive.Root

export const DialogContent = ({
  className,
  children,
  close = true,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & { close?: boolean }) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className="shade fixed inset-0 z-40 bg-[#0a0c10]/45"
    />
    <DialogPrimitive.Content
      data-slot="dialog-content"
      className={cn(
        'pop fixed top-1/2 left-1/2 z-40 max-h-[calc(100dvh-32px)] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-popover p-6 text-foreground shadow-pop outline-none',
        className,
      )}
      {...props}
    >
      {children}
      {close && (
        <DialogPrimitive.Close
          aria-label="Close"
          className="absolute top-4 right-4 grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <XIcon className="size-4" />
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
)

export const DialogTitle = ({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Title>) => (
  <DialogPrimitive.Title
    data-slot="dialog-title"
    className={cn(
      'mb-3.5 pr-8 font-semibold text-lg leading-snug [overflow-wrap:anywhere]',
      className,
    )}
    {...props}
  />
)
