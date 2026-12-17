import type { HTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      className={cn(
        'rounded-[var(--radius-lg)] border border-line bg-surface-1 backdrop-blur-xl shadow-[var(--shadow-card)]',
        className
      )}
      {...props}
    />
  )
}
