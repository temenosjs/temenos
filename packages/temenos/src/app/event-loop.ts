import {
  type HistogramSeries,
  header,
  histogramLines,
  newHistogram,
  observe,
} from '../metrics/text'
import type { Registry } from '../plugins/registry'
import { getAppConfig } from './config'

/**
 * Notices when JavaScript kept the event loop busy, so nothing else in the process could run
 * (ADR-191): a timer that should fire every `TICK_MS` fires late by as long as the loop was blocked.
 * Runs only while the app listens.
 */
const TICK_MS = 50
/** Seconds. */
const BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
/** The same requests or jobs are named in the log at most this often. */
const LOG_MS = 60_000
/** Requests and jobs named in one line. */
const MAX_NAMED = 3
const MAX_SUSPECTS = 200
/** Loading modules and opening connections block the loop at the start; that alone is not logged. */
const STARTUP_MS = 10_000

/** A request or job that is running. Its `name` can still change (the route is known later). */
export interface Work {
  name: string
  readonly started: number
}

interface Loop {
  timer: ReturnType<typeof setInterval>
  readonly blockedMs: number | undefined
  readonly delays: HistogramSeries
  blocked: number
  readonly running: Set<Work>
  /** Work long enough to have blocked the loop that ended since the last tick. */
  ended: Work[]
  readonly logged: Map<string, number>
}

const loops = new WeakMap<Registry, Loop>()

/** Notes work that starts now; `undefined` (nothing to do) while the loop is not watched. */
export function workStarted(registry: Registry, name: string): Work | undefined {
  const loop = loops.get(registry)
  if (!loop) return undefined
  const work = { name, started: performance.now() }
  loop.running.add(work)
  return work
}

export function workEnded(registry: Registry, work: Work | undefined): void {
  if (!work) return
  const loop = loops.get(registry)
  if (!loop?.running.delete(work) || loop.blockedMs === undefined) return
  if (performance.now() - work.started >= loop.blockedMs - TICK_MS) loop.ended.push(work)
}

/**
 * The work that can have blocked the loop for `late` ms until `now`: it started before the block and
 * ran through it. The latest first: a handler that computes blocks the loop right after it starts,
 * while older ones only waited.
 */
function suspects(loop: Loop, now: number, late: number): string[] {
  const before = now - late + TICK_MS
  const names = [...loop.running, ...loop.ended]
    .filter((work) => work.started <= before)
    .sort((a, b) => b.started - a.started)
    .map((work) => work.name)
  return [...new Set(names)].slice(0, MAX_NAMED)
}

/** Starts watching (the app listens now). Does nothing when it is watched already. */
export function watchEventLoop(registry: Registry): void {
  if (loops.has(registry)) return
  const blockedMs = getAppConfig(registry.app).logger.blockedMs
  let last = performance.now()
  let cpu = process.cpuUsage()
  const begun = last
  const tick = () => {
    const now = performance.now()
    const late = Math.max(0, now - last - TICK_MS)
    last = now
    observe(loop.delays, BUCKETS, late / 1000)
    const before = cpu
    cpu = process.cpuUsage()
    if (blockedMs !== undefined && late >= blockedMs) {
      loop.blocked++
      report(
        registry,
        loop,
        now,
        late,
        (cpu.user - before.user + cpu.system - before.system) / 1000,
        now - begun < STARTUP_MS,
      )
    }
    loop.ended = []
  }
  const timer = setInterval(tick, TICK_MS)
  timer.unref?.()
  const loop: Loop = {
    timer,
    blockedMs,
    delays: newHistogram(BUCKETS),
    blocked: 0,
    running: new Set(),
    ended: [],
    logged: new Map(),
  }
  loops.set(registry, loop)
}

function report(
  registry: Registry,
  loop: Loop,
  now: number,
  late: number,
  cpuMs: number,
  starting: boolean,
): void {
  const running = suspects(loop, now, late)
  if (starting && running.length === 0) return
  const key = running.join()
  const before = loop.logged.get(key)
  if (before !== undefined && now - before < LOG_MS) return
  if (loop.logged.size >= MAX_SUSPECTS) loop.logged.clear()
  loop.logged.set(key, now)
  const fields = { blockedMs: Math.round(late), cpuMs: Math.round(cpuMs), running }
  // a loop blocked by code burns CPU all along; one that hardly used any was not given any
  if (cpuMs < late / 2) {
    registry.logger.warn(
      'the process stood still: nothing ran meanwhile, but it used little CPU. A CPU limit, an overloaded machine, or synchronous file or process calls do this',
      fields,
    )
  } else {
    registry.logger.warn(
      'the event loop was blocked: no other request could be answered meanwhile. Move the heavy work to a job that runs in another process',
      fields,
    )
  }
}

export function unwatchEventLoop(registry: Registry): void {
  const loop = loops.get(registry)
  if (!loop) return
  clearInterval(loop.timer)
  loops.delete(registry)
}

export function renderEventLoopMetrics(registry: Registry): string {
  const loop = loops.get(registry)
  if (!loop) return ''
  return `${[
    ...header(
      'temenos_event_loop_delay_seconds',
      'histogram',
      'How late a timer fired, sampled 20 times a second: the time nothing else could run.',
    ),
    ...histogramLines('temenos_event_loop_delay_seconds', BUCKETS, loop.delays),
    ...header(
      'temenos_event_loop_blocked_total',
      'counter',
      'Times the event loop was blocked for logger.blockedMs or longer.',
    ),
    `temenos_event_loop_blocked_total ${loop.blocked}`,
  ].join('\n')}\n`
}
