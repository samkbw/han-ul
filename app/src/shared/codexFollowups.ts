export const followUpModes = ['queue', 'steer', 'interrupt'] as const
export type FollowUpMode = typeof followUpModes[number]
export interface FollowUpSettings { mode: FollowUpMode; modes: FollowUpMode[] }
export function followUpMode(mode: FollowUpMode, invert: boolean, available: FollowUpMode[]): FollowUpMode | undefined {
  const wanted = invert ? mode === 'queue' ? 'steer' : 'queue' : mode
  return available.includes(wanted) ? wanted : available.includes('steer') ? 'steer' : available[0]
}
export function invertFollowUpKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey
}
