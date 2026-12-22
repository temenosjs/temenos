import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

const badgeVariants = cva(
  'inline-flex min-h-[22px] items-center rounded-sm px-[7px] font-medium text-xs/4 whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'bg-accent text-foreground',
        ok: 'bg-accent text-ok',
        warn: 'bg-accent text-warn',
        you: 'bg-link/10 text-link',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

export const Badge = ({
  className,
  variant,
  ...props
}: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) => (
  <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
)
