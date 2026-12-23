import { heapStats } from 'bun:jsc'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeHeapSnapshot } from 'node:v8'

/** Object types `GET /heap` lists: the most numerous first. */
const TYPES = 50

/**
 * What `GET /heap` answers: the objects alive after a garbage collection, by type. Takes a fraction
 * of a second, so it can be asked for every few minutes: a type that only ever grows is the leak.
 */
export function heapSummary() {
  Bun.gc(true)
  const stats = heapStats()
  const memory = process.memoryUsage()
  return {
    at: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    residentBytes: memory.rss,
    heapBytes: stats.heapSize,
    /** Memory held outside the heap by objects in it: buffers, strings, typed arrays. */
    externalBytes: stats.extraMemorySize,
    objects: stats.objectCount,
    types: Object.entries(stats.objectTypeCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, TYPES)
      .map(([type, count]) => ({ type, count })),
  }
}

/** `GET /heap/snapshot`: written to a temporary file, not built as a string beside the heap. */
export function heapSnapshot(): Response {
  const name = `heap-${new Date().toISOString().replace(/[:.]/g, '-')}.heapsnapshot`
  const path = join(tmpdir(), `temenos-${crypto.randomUUID()}.heapsnapshot`)
  const remove = () => rm(path, { force: true })
  try {
    writeHeapSnapshot(path)
  } catch (error) {
    void remove()
    throw error
  }
  const reader = Bun.file(path).stream().getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (!done) return controller.enqueue(value)
      controller.close()
      await remove()
    },
    async cancel() {
      await reader.cancel().catch(() => {})
      await remove()
    },
  })
  return new Response(body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  })
}
