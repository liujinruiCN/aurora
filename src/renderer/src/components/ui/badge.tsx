import { cva, type VariantProps } from 'class-variance-authority'
import type { HTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

const badgeVariants = cva(
  'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tracking-wide',
  {
    variants: {
      tone: {
        accent: 'bg-accent/15 text-accent',
        positive: 'bg-positive/15 text-positive',
        neutral: 'bg-surface-2 text-secondary border border-line'
      }
    },
    defaultVariants: { tone: 'neutral' }
  }
)

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps): React.JSX.Element {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />
}
