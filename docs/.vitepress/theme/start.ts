/**
 * The "What are you building?" paths and the setup builder's choices. One file, so the home page,
 * the start page and the builder say the same thing. docs/scripts/start.test.ts checks every
 * command here against the real `tmn new` and `tmn add`.
 */

export interface StartPath {
  /** The page: /guides/path-<id> */
  id: string
  title: string
  /** One line: who it is for. */
  summary: string
  /** A Lucide icon name, see PathChooser.vue. */
  icon: 'globe' | 'building' | 'sparkles' | 'clock' | 'webhook' | 'network'
  /** What the path ends with, for the card. */
  tags: string[]
}

export const PATHS: readonly StartPath[] = [
  {
    id: 'api',
    title: 'An API for a web or mobile app',
    summary: 'Sign-up and login, data in Postgres, a typed client for your frontend.',
    icon: 'globe',
    tags: ['Postgres', 'Better Auth', 'typed client'],
  },
  {
    id: 'saas',
    title: 'A SaaS backend',
    summary: 'Customers whose data never mixes, roles, payments and emails.',
    icon: 'building',
    tags: ['tenants', 'Stripe', 'jobs', 'email'],
  },
  {
    id: 'ai',
    title: 'An AI feature',
    summary:
      'Call Claude or OpenAI from a route, with a cost limit and tests that never call the API.',
    icon: 'sparkles',
    tags: ['Anthropic', 'structured output', 'streaming'],
  },
  {
    id: 'background',
    title: 'Jobs, schedules and events',
    summary: 'Work that runs after the request, every morning, or when something happens.',
    icon: 'clock',
    tags: ['pg-boss', 'cron', 'events'],
  },
  {
    id: 'integrations',
    title: 'Webhooks and integrations',
    summary: 'Take calls from Stripe or GitHub, call other APIs, and never do the same work twice.',
    icon: 'webhook',
    tags: ['signatures', 'retries', 'API keys'],
  },
  {
    id: 'services',
    title: 'A system of services',
    summary: 'Several apps that call each other and share events, behind one gateway.',
    icon: 'network',
    tags: ['gateway', 'broker', 'sagas'],
  },
]

/** One question of `tmn new`, in its order. The values match packages/temenos/src/cli/commands/new.ts. */
export interface SetupQuestion {
  key: 'database' | 'auth' | 'queue' | 'cache' | 'mail' | 'validation'
  label: string
  options: readonly { value: string; label: string; hint: string }[]
  /** `tmn new`'s own default, with a database. */
  default: string
}

export const QUESTIONS: readonly SetupQuestion[] = [
  {
    key: 'database',
    label: 'Database',
    default: 'postgres',
    options: [
      { value: 'postgres', label: 'Postgres', hint: 'The default. Every feature works on it.' },
      { value: 'mysql', label: 'MySQL or MariaDB', hint: 'Through Drizzle.' },
      { value: 'sqlite', label: 'SQLite', hint: 'One file, or Turso with libsql.' },
      { value: 'none', label: 'None', hint: 'No tables. Add one later with tmn add drizzle.' },
    ],
  },
  {
    key: 'auth',
    label: 'Login',
    default: 'better-auth',
    options: [
      {
        value: 'better-auth',
        label: 'Better Auth',
        hint: 'Email and password, sessions, social sign-in.',
      },
      { value: 'jwt', label: 'JWT', hint: 'Bearer tokens you sign, or from an identity provider.' },
      { value: 'oauth', label: 'Google and GitHub', hint: 'Sign in with an existing account.' },
      { value: 'api-keys', label: 'API keys', hint: 'For scripts and other servers.' },
      { value: 'none', label: 'None', hint: 'Every route must be public, or bring your own.' },
    ],
  },
  {
    key: 'queue',
    label: 'Background jobs',
    default: 'pg-boss',
    options: [
      { value: 'pg-boss', label: 'pg-boss', hint: 'On your Postgres: nothing else to run.' },
      { value: 'bullmq', label: 'BullMQ', hint: 'On Redis.' },
      {
        value: 'none',
        label: 'In memory',
        hint: 'Fine on one instance; jobs are lost on restart.',
      },
    ],
  },
  {
    key: 'cache',
    label: 'Shared cache',
    default: 'none',
    options: [
      { value: 'none', label: 'In memory', hint: 'One copy per instance: fine for one instance.' },
      { value: 'redis', label: 'Redis', hint: 'Cache and rate limits shared by every instance.' },
      {
        value: 'memcached',
        label: 'Memcached',
        hint: 'Cache and rate limits shared by every instance.',
      },
    ],
  },
  {
    key: 'mail',
    label: 'Email',
    default: 'none',
    options: [
      { value: 'none', label: 'None yet', hint: 'Development prints each mail in the log.' },
      { value: 'resend', label: 'Resend', hint: 'An API key and a sender address.' },
      { value: 'sendgrid', label: 'SendGrid', hint: "Twilio's email service: an API key." },
      { value: 'ses', label: 'Amazon SES', hint: 'For apps on AWS: a region and a role.' },
      { value: 'postmark', label: 'Postmark', hint: 'A server token.' },
      { value: 'mailgun', label: 'Mailgun', hint: 'An API key and your sending domain.' },
      { value: 'brevo', label: 'Brevo', hint: 'An API key.' },
      { value: 'smtp', label: 'SMTP', hint: 'Any mail server.' },
    ],
  },
  {
    key: 'validation',
    label: 'Schemas',
    default: 'typebox',
    options: [
      { value: 'typebox', label: 'TypeBox (t)', hint: 'The default, used in every guide.' },
      { value: 'zod', label: 'Zod', hint: 'If your team already writes Zod.' },
    ],
  },
]

/** The features `tmn new` does not ask about: each is one `tmn add`. */
export interface Extra {
  plugin: string
  label: string
  group: string
}

export const EXTRAS: readonly Extra[] = [
  { plugin: 'stripe', label: 'Stripe', group: 'Payments' },
  { plugin: 'razorpay', label: 'Razorpay', group: 'Payments' },
  { plugin: 'paypal', label: 'PayPal', group: 'Payments' },
  { plugin: 'paddle', label: 'Paddle', group: 'Payments' },
  { plugin: 'mollie', label: 'Mollie', group: 'Payments' },
  { plugin: 'cashfree', label: 'Cashfree', group: 'Payments' },
  { plugin: 'paystack', label: 'Paystack', group: 'Payments' },
  { plugin: 's3', label: 'S3 or R2', group: 'File storage' },
  { plugin: 'gcs', label: 'Google Cloud Storage', group: 'File storage' },
  { plugin: 'azure-blob', label: 'Azure Blob', group: 'File storage' },
  { plugin: 'twilio', label: 'Twilio', group: 'SMS' },
  { plugin: 'msg91', label: 'MSG91', group: 'SMS' },
  { plugin: 'web-push', label: 'Browsers (Web Push)', group: 'Push notifications' },
  { plugin: 'fcm', label: 'Phones (Firebase)', group: 'Push notifications' },
  { plugin: 'meilisearch', label: 'Meilisearch', group: 'Search' },
  { plugin: 'typesense', label: 'Typesense', group: 'Search' },
  { plugin: 'anthropic', label: 'Anthropic (Claude)', group: 'AI models' },
  { plugin: 'openai', label: 'OpenAI', group: 'AI models' },
  { plugin: 'webhooks', label: 'Outgoing webhooks', group: 'Integrations' },
  { plugin: 'posthog', label: 'PostHog', group: 'Feature flags' },
  { plugin: 'launchdarkly', label: 'LaunchDarkly', group: 'Feature flags' },
  { plugin: 'sentry', label: 'Sentry', group: 'Errors and tracing' },
  { plugin: 'opentelemetry', label: 'OpenTelemetry', group: 'Errors and tracing' },
  { plugin: 'server-timing', label: 'Server timing', group: 'Errors and tracing' },
  { plugin: 'jobs-dashboard', label: 'Job dashboard', group: 'Dashboards' },
  { plugin: 'devtools', label: 'Devtools', group: 'Development' },
  { plugin: 'react-email', label: 'React Email preview', group: 'Development' },
]

/** Extras that are one provider each: picking one drops the other. */
export const ONE_OF: readonly string[] = [
  'Payments',
  'File storage',
  'SMS',
  'Push notifications',
  'Search',
  'AI models',
  'Feature flags',
]

export type Answers = Record<SetupQuestion['key'], string>

/** Why `value` cannot go with `database`, as `tmn new` says it, or undefined when it can. */
export function unavailable(key: string, value: string, database: string): string | undefined {
  const needsDatabase =
    (key === 'auth' && ['better-auth', 'api-keys'].includes(value)) ||
    (key === 'queue' && value === 'pg-boss')
  if (database === 'none' && needsDatabase) return 'needs a database'
  if (database !== 'none' && database !== 'postgres' && key === 'queue' && value === 'pg-boss')
    return 'works on Postgres only'
  return undefined
}

/** `tmn new`'s default for `key` once the database is chosen. */
export function defaultFor(key: SetupQuestion['key'], database: string): string {
  const question = QUESTIONS.find((q) => q.key === key)
  const value = question?.default ?? 'none'
  return unavailable(key, value, database) ? 'none' : value
}

/** The commands for these answers: the CLI's install, `tmn new` with every flag, then one `tmn add` per extra. */
export function commands(name: string, answers: Answers, extras: readonly string[]): string[] {
  const flags = QUESTIONS.map((q) => `--${q.key} ${answers[q.key]}`)
  // --validation typebox is the default: leave it out so the line stays short
  const shown = flags.filter((f) => f !== '--validation typebox')
  const lines = [
    'bun add -g temenos    # once: installs the tmn command',
    `tmn new ${name} ${shown.join(' ')} --yes --install`,
    `cd ${name}`,
  ]
  for (const plugin of extras) lines.push(`tmn add ${plugin} --yes`)
  lines.push('cp .env.example .env    # then fill in the values it lists')
  const dbname = name.replaceAll('-', '_')
  // the server that DATABASE_URL in the new app's .env.example points at
  if (answers.database === 'postgres')
    lines.push(
      `docker run -d --name ${name}-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=${dbname} postgres:17    # or your own Postgres`,
    )
  if (answers.database === 'mysql')
    lines.push(
      `docker run -d --name ${name}-db -p 3306:3306 -e MYSQL_ROOT_PASSWORD=password -e MYSQL_DATABASE=${dbname} mysql:8.4    # or your own MySQL`,
    )
  if (answers.auth === 'better-auth' || answers.auth === 'api-keys')
    lines.push('tmn db generate && tmn db migrate    # the login tables')
  lines.push('tmn dev')
  return lines
}
