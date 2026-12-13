/** The contracts, in the order an app usually picks them, with what your code calls. */
export const CONTRACTS = [
  { id: 'Database', label: 'Database', calls: 'transaction()' },
  { id: 'Auth', label: 'Auth', calls: 'user' },
  { id: 'Queue', label: 'Queue', calls: 'queue.add()' },
  { id: 'Cache', label: 'Cache', calls: 'cache.wrap()' },
  { id: 'Mail', label: 'Mail', calls: 'mail.send()' },
  { id: 'Sms', label: 'SMS', calls: 'sms.send()' },
  { id: 'Storage', label: 'Storage', calls: 'storage.put()' },
  { id: 'Search', label: 'Search', calls: 'search.query()' },
  { id: 'Payments', label: 'Payments', calls: 'payments.checkout()' },
  { id: 'Tracing', label: 'Tracing', calls: 'automatic' },
  { id: 'ErrorTracker', label: 'Errors', calls: 'automatic' },
] as const
