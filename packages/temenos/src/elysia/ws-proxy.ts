/**
 * Joins a browser's WebSocket (accepted by Elysia) to one opened to a service, for a gateway.
 * Messages are passed on untouched, both ways: Elysia would otherwise parse each text message as
 * JSON or a number first, so the browser side's message handler is replaced on the Bun socket.
 */

/** The parts of Elysia's socket wrapper used here. */
interface Accepted {
  raw: {
    data: { message?: (ws: unknown, message: string | Uint8Array) => unknown }
    send(data: string | ArrayBuffer | Uint8Array): unknown
    close(code?: number, reason?: string): unknown
  }
}

/** Messages a browser may send before the service's side is open. */
const MAX_WAITING = 64

/** A close code a server may send: the ones that only describe a dropped connection are not. */
function sendable(code: number): number {
  if (code === 1005) return 1000
  if (code === 1006 || code === 1015 || code < 1000 || code >= 5000) return 1011
  return code
}

/**
 * Pipes `ws` and `upstream` together until either closes. `timeout` ms is how long the service
 * may take to accept. Returns the function that closes the service's side (call it when the
 * browser leaves).
 */
export function pipeSocket(ws: Accepted, upstream: WebSocket, timeout: number): () => void {
  const browser = ws.raw
  const waiting: (string | Uint8Array)[] = []
  let done = false
  const finish = (code: number, reason: string) => {
    if (done) return
    done = true
    clearTimeout(timer)
    try {
      browser.close(sendable(code), reason)
    } catch {}
  }
  const timer = setTimeout(() => {
    finish(1011, 'the service did not answer')
    upstream.close()
  }, timeout)
  upstream.binaryType = 'arraybuffer'
  browser.data.message = (_socket, message) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(message)
    else if (upstream.readyState === WebSocket.CONNECTING) {
      waiting.push(message)
      if (waiting.length > MAX_WAITING) {
        finish(1008, 'too many messages before the service answered')
        upstream.close()
      }
    }
  }
  upstream.onopen = () => {
    clearTimeout(timer)
    for (const message of waiting.splice(0)) upstream.send(message)
  }
  upstream.onmessage = (event) => {
    try {
      browser.send(event.data as string | ArrayBuffer)
    } catch {}
  }
  upstream.onclose = (event) => finish(event.code, event.reason)
  upstream.onerror = () => {
    // a close event follows
  }
  return () => {
    done = true
    clearTimeout(timer)
    if (upstream.readyState === WebSocket.CONNECTING || upstream.readyState === WebSocket.OPEN) {
      upstream.close(1000)
    }
  }
}
