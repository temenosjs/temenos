/** One thing with a deadline, and its place among the others. */
export interface Waiting {
  start: number
  ms: number
  fire: (() => void) | undefined
  previous?: Waiting | undefined
  next?: Waiting | undefined
}

/**
 * Deadlines that are all equally far away, watched by one timer (ADR-199). They stand in the order
 * they came, which is then the order their time is up in, so the timer only has to watch the oldest.
 */
/** What a timer of its own would do with an error of `fire`: it surfaces as an uncaught error. */
const surface = (error: unknown): void => {
  queueMicrotask(() => {
    throw error
  })
}

/**
 * @param failed Told when a `fire` throws. One that throws never keeps the others from firing.
 */
export function sharedDeadlines(failed: (error: unknown) => void = surface) {
  let first: Waiting | undefined
  let last: Waiting | undefined
  let watching = false

  function leave(one: Waiting): void {
    if (one.previous) one.previous.next = one.next
    else if (first === one) first = one.next
    else return // not here (any more)
    if (one.next) one.next.previous = one.previous
    else last = one.previous
    one.previous = undefined
    one.next = undefined
  }

  function watch(one: Waiting): void {
    watching = true
    // the server keeps the process running, not this
    setTimeout(check, Math.max(1, one.start + one.ms - Date.now())).unref()
  }

  function check(): void {
    watching = false
    while (first && first.start + first.ms <= Date.now()) {
      const late = first
      leave(late)
      try {
        late.fire?.()
      } catch (error) {
        // the deadlines behind this one are still due: carry on, and say so afterwards
        failed(error)
      }
    }
    if (first) watch(first)
  }

  return {
    join(one: Waiting): void {
      if (last) {
        one.previous = last
        last.next = one
      } else first = one
      last = one
      if (!watching) watch(one)
    },
    leave,
  }
}
