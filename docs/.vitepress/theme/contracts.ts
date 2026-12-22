/**
 * The contracts, in the order an app usually picks them, with what your code calls. `hue` tints the
 * plugin tiles of the contract (catalog, sidebar, plugin pages).
 */
export const CONTRACTS = [
  { id: 'Database', label: 'Data', calls: 'transaction()', hue: 228 },
  { id: 'Auth', label: 'Auth', calls: 'user', hue: 262 },
  { id: 'Queue', label: 'Queue', calls: 'queue.add()', hue: 32 },
  { id: 'Cache', label: 'Cache', calls: 'cache.wrap()', hue: 350 },
  { id: 'Mail', label: 'Mail', calls: 'mail.send()', hue: 178 },
  { id: 'Sms', label: 'SMS', calls: 'sms.send()', hue: 142 },
  { id: 'Push', label: 'Push', calls: 'notify()', hue: 118 },
  { id: 'Storage', label: 'Storage', calls: 'storage.put()', hue: 18 },
  { id: 'Search', label: 'Search', calls: 'search.query()', hue: 196 },
  { id: 'Payments', label: 'Payments', calls: 'payments.checkout()', hue: 158 },
  { id: 'Webhooks', label: 'Outgoing webhooks', calls: 'emit() to your customers', hue: 96 },
  { id: 'Ai', label: 'AI', calls: 'ai.generate()', hue: 30 },
  { id: 'Flags', label: 'Feature flags', calls: 'flags.enabled()', hue: 88 },
  { id: 'Broker', label: 'Messaging', calls: 'emit() between services', hue: 290 },
  { id: 'Gateway', label: 'Gateway', calls: 'one entry point for a system', hue: 210 },
  { id: 'Tracing', label: 'Tracing', calls: 'automatic', hue: 244 },
  { id: 'ErrorTracker', label: 'Errors', calls: 'automatic', hue: 322 },
  { id: 'ServerTiming', label: 'Server timing', calls: 'automatic', hue: 54 },
  { id: 'JobsDashboard', label: 'Job dashboard', calls: 'a page at /admin/jobs', hue: 12 },
] as const

/** Two letters for a plugin's tile: "drizzle" → "Dr", "s3" → "S3". */
export function monogram(name: string): string {
  const clean = name.replace(/[^a-z0-9]/gi, '')
  return (clean[0] ?? '').toUpperCase() + (clean[1] ?? '')
}
