// Playtest hooks (?playtest): an event log the harness asserts on, and a per-tick hook its in-page agent drives the
// real input layer from. Inert in normal play: logging is off and the hook is unset.
export interface PlayEvent { t: number; type: string; [k: string]: unknown }
export const playtest = {
  on: typeof location !== 'undefined' && new URLSearchParams(location.search).has('playtest'),
  events: [] as PlayEvent[],
  clock: () => 0,
  /** Set by the harness's agent: called once per simulation tick, just before input is sampled. */
  tick: null as ((t: number) => void) | null,
};
export function logEvent(type: string, data: Record<string, unknown> = {}): void {
  if (!playtest.on) return;
  const e = { t: +playtest.clock().toFixed(3), type, ...data };
  playtest.events.push(e);
  (window as unknown as { __ptSink?: (load: number, e: PlayEvent) => void }).__ptSink?.(performance.timeOrigin, e); // the harness hears it at once, even from a page about to unload
}
