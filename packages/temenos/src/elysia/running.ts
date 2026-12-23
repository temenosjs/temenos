import type { Work } from '../app/event-loop'

/** The requests being handled while the event loop is watched (see `app/event-loop.ts`). */
const running = new WeakMap<Request, Work>()

export function noteWork(request: Request, work: Work | undefined): void {
  if (work) running.set(request, work)
}

/** Names a running request after its route, once the router found it. */
export function nameWork(request: Request, route: string | undefined): void {
  const work = route ? running.get(request) : undefined
  if (work) work.name = `${request.method} ${route}`
}

export function forgetWork(request: Request): Work | undefined {
  const work = running.get(request)
  if (work) running.delete(request)
  return work
}
