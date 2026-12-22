import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-medium text-[13px] leading-none outline-none transition-colors hover:no-underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[15px]",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary-hover',
        destructive: 'bg-destructive text-background hover:bg-destructive/90',
        outline: 'border-border bg-background text-foreground shadow-xs hover:bg-accent',
        ghost:
          'text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground',
        // on the dark bar of the selection
        bar: 'max-[760px]:px-2 text-white hover:bg-white/15 focus-visible:ring-white',
        link: 'text-link underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-8 px-[11px]',
        xs: "h-6 gap-1 rounded-sm px-[7px] text-[12.5px] [&_svg:not([class*='size-'])]:size-[13px]",
        lg: 'h-[42px] px-4',
        icon: 'size-8',
        'icon-sm': 'size-7',
      },
    },
    defaultVariants: { variant: 'outline', size: 'default' },
  },
)

export function Button({
  className,
  variant,
  size,
  asChild = false,
  type = 'button',
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button'
  return (
    <Comp
      data-slot="button"
      {...(!asChild && { type })}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}
