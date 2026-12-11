/** What the `webhook` route option remembers about a request while it is being handled. */
const verified = new WeakMap<Request, { key: string; release: (key: string) => void }>()
/** Why `parse` refused a request, to be thrown by `transform`. */
const rejected = new WeakMap<Request, unknown>()

export const webhookState = {
  verified,
  rejected,
  /** Forget the delivery of a request whose handler failed, so the provider's retry gets through. */
  release(request: Request): void {
    const entry = verified.get(request)
    if (!entry) return
    verified.delete(request) // once only
    entry.release(entry.key)
  },
}
