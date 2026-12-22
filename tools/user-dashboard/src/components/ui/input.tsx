import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

const field =
  'w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-[13px] leading-5 text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:bg-accent disabled:text-muted-foreground aria-invalid:border-destructive max-md:text-base'

export const Input = ({ className, ...props }: ComponentProps<'input'>) => (
  <input data-slot="input" className={cn(field, 'h-[34px]', className)} {...props} />
)

export const Textarea = ({ className, ...props }: ComponentProps<'textarea'>) => (
  <textarea data-slot="textarea" className={cn(field, 'resize-y py-1.5', className)} {...props} />
)
