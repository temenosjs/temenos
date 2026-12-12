
// Start it with: queue.add({{camel}}, { id: '...' })
export const {{camel}} = job(
  '{{name}}',
  async (payload: { id: string }) => {
    // Do the work here. A job can run again after a failure, so make it safe to repeat.
    void payload
  },
  { retry: { attempts: 5, backoff: 'exponential', delay: '1m' } },
)
