import * as RadixTooltip from '@radix-ui/react-tooltip'
import type { ReactNode } from 'react'

export function Tip({ label, children }: { label: string; children: ReactNode }): React.JSX.Element {
  return (
    <RadixTooltip.Root delayDuration={200}>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          sideOffset={8}
          className="z-50 rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-xs text-primary shadow-lg backdrop-blur-xl"
        >
          {label}
          <RadixTooltip.Arrow className="fill-[var(--bg-elevated)]" />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  )
}
