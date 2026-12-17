export type IconName =
  | 'house'
  | 'presentation'
  | 'waveform'
  | 'clock-counter-clockwise'
  | 'calendar-dots'
  | 'toolbox'
  | 'gear-six'

export interface ModuleManifest {
  id: string
  order: number
  route: string
  icon: IconName
  titleKey: string
  descriptionKey?: string
}
