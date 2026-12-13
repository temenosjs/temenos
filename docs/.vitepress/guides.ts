/** The guides, grouped for the sidebar. A guide that is not listed here fails the build. */
export const GROUPS: { text: string; pages: string[] }[] = [
  {
    text: 'Get started',
    pages: [
      'installation',
      'tutorial',
      'project-structure',
      'build-with-ai',
      'create-app',
      'cli',
      'plugins',
      'write-a-plugin',
    ],
  },
  {
    text: 'Routes and requests',
    pages: [
      'routes',
      'resource',
      'lists',
      'validation',
      'common-schemas',
      'responses',
      'request-context',
      'services',
      'http',
      'time',
    ],
  },
  {
    text: 'Concepts',
    pages: [
      'philosophy',
      'request-lifecycle',
      'concepts-plugins',
      'concepts-context',
      'elysia-underneath',
    ],
  },
  { text: 'Errors', pages: ['errors', 'i18n'] },
  { text: 'Data', pages: ['database', 'columns', 'multi-tenancy'] },
  {
    text: 'Security',
    pages: ['auth', 'security', 'rate-limiting', 'idempotency', 'limits', 'crypto', 'webhooks'],
  },
  { text: 'Background work', pages: ['events', 'jobs', 'realtime'] },
  {
    text: 'Services',
    pages: ['mail', 'sms', 'storage', 'cache', 'search', 'payments', 'flags'],
  },
  {
    text: 'Running in production',
    pages: [
      'environment-variables',
      'logging',
      'tracing',
      'operations',
      'graceful-shutdown',
      'api-reference',
    ],
  },
  { text: 'Testing', pages: ['testing'] },
]
