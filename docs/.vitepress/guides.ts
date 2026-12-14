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
      'devtools',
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
      'route-options',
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
    pages: [
      'auth',
      'authorization',
      'security',
      'rate-limiting',
      'idempotency',
      'limits',
      'crypto',
      'webhooks',
    ],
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
      'deployment',
      'upgrading',
    ],
  },
  { text: 'Testing', pages: ['testing'] },
  { text: 'More', pages: ['recipes', 'faq'] },
]

/** A shorter name for the sidebar, where a guide's title is too long to fit on one line. */
export const SIDEBAR_LABELS: Record<string, string> = {
  installation: 'Installation',
  'build-with-ai': 'Build with an AI agent',
  'write-a-plugin': 'Write a plugin',
  'request-context': 'The current user',
  services: 'Services overview',
  http: 'Calling other services',
  time: 'Dates and timezones',
  'concepts-context': 'Transactions and context',
  i18n: 'Translated errors',
  storage: 'File storage',
  operations: 'Health and metrics',
  faq: 'FAQ',
}
