import type { AnyElysia } from 'elysia'

/**
 * Tells Elysia that a hook never returns a promise, so the request path built around it stays
 * synchronous (no `async` wrapper, no `await`).
 *
 * Elysia decides whether a hook is async by reading its source: a hook whose text holds `return f(`
 * or `=> f(` anywhere, even inside a callback it only creates, counts as async. It caches its answer
 * in the hook's own `isAsync` field and reads that first, which is what this sets. Use it only on a
 * hook that is synchronous on every path: Elysia does not await a hook marked this way.
 */
export function markSync(
  app: AnyElysia,
  event: 'request' | 'afterHandle',
  fn: (...args: never[]) => unknown,
): void {
  const hooks = (app as unknown as { event?: Record<string, unknown[]> }).event?.[event]
  for (const hook of hooks ?? []) {
    if (hook && typeof hook === 'object' && (hook as { fn?: unknown }).fn === fn) {
      ;(hook as { isAsync?: boolean }).isAsync = false
    }
  }
}
