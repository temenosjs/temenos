/**
 * The status a response went out with, for logs and metrics. A handler that returns a `Response`
 * (or Elysia's `status(404, ...)`) does not set `set.status`, so that alone would count such
 * responses as 200.
 *
 * Pass the hook's own destructured `set` and `responseValue`, never the whole context: Elysia reads
 * a hook's source to decide what to prepare, and a context handed on whole makes it parse every
 * request's body, which a route reading the raw body then finds consumed.
 */
export function responseStatus(
  set: { status?: number | string } | undefined,
  value: unknown,
): number {
  if (value instanceof Response) return value.status
  if (
    typeof value === 'object' &&
    value !== null &&
    (value as { constructor?: { name?: string } }).constructor?.name ===
      'ElysiaCustomStatusResponse' &&
    typeof (value as { code?: unknown }).code === 'number'
  ) {
    return (value as { code: number }).code
  }
  const status = Number(set?.status ?? 200)
  return Number.isFinite(status) ? status : 200
}
