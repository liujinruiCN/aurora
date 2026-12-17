export type GreetingKey =
  | 'dashboard.greetingMorning'
  | 'dashboard.greetingAfternoon'
  | 'dashboard.greetingEvening'
  | 'dashboard.greetingNight'

export function greetingKeyForHour(hour: number): GreetingKey {
  if (hour >= 5 && hour < 12) return 'dashboard.greetingMorning'
  if (hour >= 12 && hour < 18) return 'dashboard.greetingAfternoon'
  if (hour >= 18 && hour < 23) return 'dashboard.greetingEvening'
  return 'dashboard.greetingNight'
}
