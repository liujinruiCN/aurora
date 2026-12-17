import type { ReactNode } from 'react'
import { Card } from '../../../components/ui/card'

export function StatCard(props: {
  id: string
  label: string
  value: number
  unit: string
  icon: ReactNode
}): React.JSX.Element {
  return (
    <Card data-testid={props.id} className="flex items-center justify-between p-4">
      <div>
        <p className="text-xs text-secondary">{props.label}</p>
        <p className="mt-1 text-2xl font-bold tabular-nums">
          {props.value}
          <span className="ml-1 text-xs font-normal text-faint">{props.unit}</span>
        </p>
      </div>
      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent">
        {props.icon}
      </div>
    </Card>
  )
}
