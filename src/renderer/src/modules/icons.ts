import {
  CalendarDots,
  ClockCounterClockwise,
  GearSix,
  House,
  Presentation,
  Toolbox,
  Waveform,
  type Icon
} from '@phosphor-icons/react'
import type { IconName } from './manifest'

export const moduleIcons: Record<IconName, Icon> = {
  house: House,
  presentation: Presentation,
  waveform: Waveform,
  'clock-counter-clockwise': ClockCounterClockwise,
  'calendar-dots': CalendarDots,
  toolbox: Toolbox,
  'gear-six': GearSix
}
