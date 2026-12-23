import type { UsePosition } from './gen/ast'
import { PACKAGE_RANGE } from './range'

/** A line the plugin needs in `src/config/env.ts` (its own variables stay in the plugin). */
export interface AppEnvEntry {
  name: string
  /** The schema written after the name, e.g. `t.String()`. */
  schema: string
  /** The value shown in `.env.example`. `{dbname}` is the app name with `_`. */
  example: string
}

/** A variable the plugin reads itself; only `.env.example` gets a line. */
export interface PluginEnvEntry {
  name: string
  example: string
  comment?: string
}

/** What `tmn add` knows about an official plugin, so it can show the change before making it. */
/** What a plugin that keeps data writes in an app whose database is not Drizzle's. */
export interface PluginOnDatabase {
  templates: readonly string[]
  /** A file in `templates/prisma` with models, added to `prisma/schema.prisma`. */
  prismaModels?: string
  notes?: readonly string[]
  /** What differs in an app that is still on Prisma 7. */
  prisma7?: Omit<PluginOnDatabase, 'prisma7'>
}

export interface PluginSpec {
  name: string
  package: string
  summary: string
  /** The contract it provides; one provider per contract, except Auth (ADR-131) and Payments (ADR-156). */
  provides:
    | 'Database'
    | 'Auth'
    | 'Queue'
    | 'Cache'
    | 'Mail'
    | 'Sms'
    | 'Push'
    | 'Storage'
    | 'ErrorTracker'
    | 'Tracing'
    | 'Search'
    | 'Payments'
    | 'Ai'
    | 'Flags'
    | 'Broker'
    | 'Gateway'
    | 'ServerTiming'
    | 'JobsDashboard'
    | 'Webhooks'
  /** Other plugins that must be added first. */
  needs?: readonly string[]
  /**
   * Database plugins that do as well as `drizzle` in `needs`, and what is written for them instead of
   * the Drizzle files.
   */
  on?: Readonly<Record<string, PluginOnDatabase>>
  /** The function the plugin exports, and the expression `.use()`d in `src/app.ts`. */
  call: string
  use: string
  position: UsePosition
  /** Imports the expression needs; `local` paths are relative to the source folder. */
  imports?: readonly { from: string; local?: true; names: readonly string[] }[]
  /** Added to `package.json` dependencies. */
  dependencies: Readonly<Record<string, string>>
  /** Added to `package.json` devDependencies (tools, not runtime code). */
  devDependencies?: Readonly<Record<string, string>>
  appEnv?: readonly AppEnvEntry[]
  env?: readonly PluginEnvEntry[]
  /** Folders of `templates/new` whose files are written when they do not exist yet. */
  templates?: readonly string[]
  /** A schema file exported from `src/database/schema.ts` (relative to the source folder). */
  schemaExport?: string
  /** Lines added to `.gitignore` when they are not there yet (generated code). */
  gitignore?: readonly string[]
  /** What is left to do after adding it, shown with the changes. */
  notes?: readonly string[]
  /** What it adds to the app, for the preview. */
  adds: { routes?: readonly string[]; tables?: readonly string[]; events?: readonly string[] }
}

const ENV = { from: 'config/env', local: true, names: ['env'] } as const
const DATABASE_URL: AppEnvEntry = {
  name: 'DATABASE_URL',
  schema: 't.String()',
  example: 'postgres://postgres:postgres@localhost:5432/{dbname}',
}
const REDIS_URL: PluginEnvEntry = { name: 'REDIS_URL', example: 'redis://localhost:6379' }

export const PLUGINS: readonly PluginSpec[] = [
  {
    name: 'drizzle',
    package: '@temenosjs/drizzle',
    summary:
      'Postgres, MySQL/MariaDB or SQLite through Drizzle: transactions, DB error mapping, resource()',
    provides: 'Database',
    call: 'drizzle',
    use: 'drizzle(db)',
    // everything except Sentry, which stays first
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db'] }],
    dependencies: { '@temenosjs/drizzle': PACKAGE_RANGE, 'drizzle-orm': '^0.45' },
    devDependencies: { 'drizzle-kit': '^0.31' },
    appEnv: [DATABASE_URL],
    templates: ['database'],
    adds: {},
  },
  {
    name: 'prisma',
    package: '@temenosjs/prisma',
    summary:
      'Postgres through Prisma: transactions, DB error mapping, outbox, cron lock (no resource())',
    provides: 'Database',
    call: 'prisma',
    use: 'prisma(db, { pool })',
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db', 'pool'] }],
    dependencies: {
      '@temenosjs/prisma': PACKAGE_RANGE,
      // one release, as `prisma init` installs them
      '@prisma/orm-postgres': '~8.0.1',
      '@prisma/orm-family-sql': '~8.0.1',
      '@prisma/orm-framework': '~8.0.1',
      '@prisma/orm-target-postgres': '~8.0.1',
      '@prisma/orm-toolchain': '~8.0.1',
      pg: '^8.22',
      'temporal-polyfill': '^1.0.8',
    },
    devDependencies: { prisma: '~8.0.1', '@types/pg': '^8.20' },
    appEnv: [DATABASE_URL],
    templates: ['database-prisma'],
    adds: {},
  },
  {
    name: 'kysely',
    package: '@temenosjs/kysely',
    summary:
      'Postgres through Kysely: transactions, DB error mapping, outbox, cron lock (no resource())',
    provides: 'Database',
    call: 'kysely',
    use: 'kysely(db, { pool })',
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db', 'pool'] }],
    dependencies: { '@temenosjs/kysely': PACKAGE_RANGE, kysely: '^0.29', pg: '^8' },
    devDependencies: { '@types/pg': '^8' },
    appEnv: [DATABASE_URL],
    templates: ['database-kysely'],
    adds: {},
  },
  {
    name: 'mongodb',
    package: '@temenosjs/mongodb',
    summary:
      'MongoDB: transactions (replica set), duplicate-key errors, outbox, cron lock (no resource() or migrations)',
    provides: 'Database',
    call: 'mongodb',
    use: 'mongodb(db)',
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db'] }],
    dependencies: { '@temenosjs/mongodb': PACKAGE_RANGE, mongodb: '^7' },
    appEnv: [
      {
        name: 'MONGODB_URL',
        schema: 't.String()',
        example: 'mongodb://localhost:27017/{dbname}?replicaSet=rs0',
      },
    ],
    templates: ['database-mongodb'],
    adds: {},
  },
  {
    name: 'mongoose',
    package: '@temenosjs/mongoose',
    summary:
      'MongoDB through Mongoose: transactions your models join, duplicate-key and validation errors, outbox, cron lock (no resource())',
    provides: 'Database',
    call: 'mongoose',
    use: 'mongoose(db)',
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db'] }],
    dependencies: { '@temenosjs/mongoose': PACKAGE_RANGE, mongoose: '^9' },
    appEnv: [
      {
        name: 'MONGODB_URL',
        schema: 't.String()',
        example: 'mongodb://localhost:27017/{dbname}?replicaSet=rs0',
      },
    ],
    templates: ['database-mongoose'],
    adds: {},
  },
  {
    name: 'typeorm',
    package: '@temenosjs/typeorm',
    summary:
      'Postgres through TypeORM: transactions your repositories join, DB error mapping, outbox, cron lock (no resource())',
    provides: 'Database',
    call: 'typeorm',
    use: 'typeorm(db)',
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db'] }],
    dependencies: { '@temenosjs/typeorm': PACKAGE_RANGE, typeorm: '^1.1', pg: '^8' },
    appEnv: [DATABASE_URL],
    templates: ['database-typeorm'],
    adds: {},
  },
  {
    name: 'mikro-orm',
    package: '@temenosjs/mikro-orm',
    summary:
      'Postgres through MikroORM: an entity manager per request, transactions, DB error mapping, outbox, cron lock (no resource())',
    provides: 'Database',
    call: 'mikroOrm',
    use: 'mikroOrm(orm)',
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['orm'] }],
    dependencies: {
      '@temenosjs/mikro-orm': PACKAGE_RANGE,
      '@mikro-orm/core': '^7.2',
      '@mikro-orm/postgresql': '^7.2',
      '@mikro-orm/migrations': '^7.2',
    },
    devDependencies: { '@mikro-orm/cli': '^7.2' },
    appEnv: [DATABASE_URL],
    templates: ['database-mikro-orm'],
    adds: {},
  },
  {
    name: 'sequelize',
    package: '@temenosjs/sequelize',
    summary:
      'Postgres through Sequelize: transactions your models join, DB error mapping, outbox, cron lock (no resource())',
    provides: 'Database',
    call: 'sequelize',
    use: 'sequelize(db)',
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db'] }],
    dependencies: {
      '@temenosjs/sequelize': PACKAGE_RANGE,
      sequelize: '^6.37',
      pg: '^8',
      umzug: '^3.8',
    },
    appEnv: [DATABASE_URL],
    templates: ['database-sequelize'],
    adds: {},
  },
  {
    name: 'dynamodb',
    package: '@temenosjs/dynamodb',
    summary:
      'DynamoDB: all-or-nothing writes in transaction(), condition errors, outbox, cron lock (no resource(), no rollback tests)',
    provides: 'Database',
    call: 'dynamodb',
    use: "dynamodb(db, { table: 'temenos' })",
    position: {
      before: [
        'betterAuth',
        'jwt',
        'pgBoss',
        'bullmq',
        'redis',
        'memcached',
        'cloudflareKv',
        'resend',
        'msg91',
        's3',
      ],
    },
    imports: [{ from: 'database/db', local: true, names: ['db'] }],
    dependencies: {
      '@temenosjs/dynamodb': PACKAGE_RANGE,
      '@aws-sdk/client-dynamodb': '^3',
      '@aws-sdk/lib-dynamodb': '^3',
    },
    appEnv: [
      {
        name: 'AWS_REGION',
        schema: "t.String({ default: 'us-east-1' })",
        example: 'us-east-1',
      },
      {
        name: 'DYNAMODB_ENDPOINT',
        schema: 't.Optional(t.String())',
        example: 'http://localhost:8000',
      },
    ],
    templates: ['database-dynamodb'],
    notes: [
      'Make the tables on DynamoDB Local with `bun src/database/tables.ts`. In production leave DYNAMODB_ENDPOINT out.',
    ],
    adds: {},
  },
  {
    name: 'better-auth',
    package: '@temenosjs/better-auth',
    summary: 'Better Auth sessions and sign-in routes',
    provides: 'Auth',
    needs: ['drizzle'],
    call: 'betterAuth',
    use: 'betterAuth(auth)',
    position: 'before-modules',
    imports: [{ from: 'auth/auth', local: true, names: ['auth'] }],
    dependencies: { '@temenosjs/better-auth': PACKAGE_RANGE, 'better-auth': '^1.7' },
    appEnv: [
      {
        name: 'BETTER_AUTH_SECRET',
        schema: 't.String({ minLength: 32, secret: true })',
        example: '',
      },
      {
        name: 'BETTER_AUTH_URL',
        schema: "t.String({ default: 'http://localhost:3000' })",
        example: 'http://localhost:3000',
      },
    ],
    templates: ['auth-better-auth'],
    schemaExport: 'auth/schema',
    on: {
      prisma: {
        templates: ['auth-better-auth-prisma'],
        prismaModels: 'better-auth.prisma',
        notes: ['create the tables: tmn db generate --name auth, tmn db migrate.'],
        prisma7: {
          templates: ['auth-better-auth-prisma7'],
          prismaModels: 'better-auth-prisma7.prisma',
          notes: [
            'create the tables, then rebuild the client: tmn db generate --name auth, tmn db migrate, bunx prisma generate.',
          ],
        },
      },
      mongodb: { templates: ['auth-better-auth-mongodb'] },
    },
    adds: {
      routes: ['/api/auth/* (Better Auth: sign-up, sign-in, sessions)'],
      tables: ['user', 'session', 'account', 'verification'],
    },
    notes: [
      'to manage users in the browser, write betterAuth(auth, { dashboard: true }) in src/app.ts, make yourself an administrator with "tmn better-auth admin <email> --create" and open /admin/users.',
    ],
  },
  {
    name: 'api-keys',
    package: '@temenosjs/api-keys',
    summary: 'API key authentication for scripts and services (only hashes are stored)',
    provides: 'Auth',
    needs: ['drizzle'],
    call: 'apiKeys',
    use: 'apiKeys({ find: findApiKey })',
    position: 'before-modules',
    imports: [{ from: 'auth/api-keys', local: true, names: ['findApiKey'] }],
    dependencies: { '@temenosjs/api-keys': PACKAGE_RANGE },
    templates: ['auth-api-keys'],
    schemaExport: 'auth/api-keys.schema',
    adds: {
      tables: ['api_keys'],
    },
  },
  {
    name: 'oauth',
    package: '@temenosjs/oauth',
    summary: 'Sign in with Google and GitHub; the session is a signed cookie',
    provides: 'Auth',
    call: 'oauth',
    use: 'oauth({ providers: [google(), github()], onLogin: (profile) => ({ id: profile.provider + ":" + profile.id }) })',
    imports: [{ from: '@temenosjs/oauth', names: ['github', 'google'] }],
    position: 'before-modules',
    dependencies: { '@temenosjs/oauth': PACKAGE_RANGE },
    appEnv: [
      {
        name: 'SESSION_SECRET',
        schema: 't.String({ minLength: 32, secret: true })',
        example: '',
      },
    ],
    env: [
      { name: 'GOOGLE_CLIENT_ID', example: '' },
      { name: 'GOOGLE_CLIENT_SECRET', example: '' },
      { name: 'GITHUB_CLIENT_ID', example: '' },
      { name: 'GITHUB_CLIENT_SECRET', example: '' },
      {
        name: 'APP_URL',
        example: '',
        comment:
          'the public https address of this app; needed in production, leave empty while developing',
      },
    ],
    adds: {
      routes: ['/auth/{google|github}/login and /callback', 'POST /auth/logout'],
    },
  },
  {
    name: 'jwt',
    package: '@temenosjs/jwt',
    summary: 'Bearer-token authentication (claims become the user)',
    provides: 'Auth',
    call: 'jwt',
    use: 'jwt({ secret: env.JWT_SECRET })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/jwt': PACKAGE_RANGE },
    appEnv: [
      { name: 'JWT_SECRET', schema: 't.String({ minLength: 32, secret: true })', example: '' },
    ],
    templates: ['auth-jwt'],
    adds: {},
  },
  {
    name: 'pg-boss',
    package: '@temenosjs/pg-boss',
    summary: 'Durable jobs on your Postgres',
    provides: 'Queue',
    needs: ['drizzle'],
    call: 'pgBoss',
    use: 'pgBoss({ url: env.DATABASE_URL })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/pg-boss': PACKAGE_RANGE },
    appEnv: [DATABASE_URL],
    adds: { tables: ["the 'pgboss' schema, created in your database when the app starts"] },
  },
  {
    name: 'broker-postgres',
    package: '@temenosjs/broker-postgres',
    summary:
      'Events between the services of a system, on Postgres (small systems, local development)',
    provides: 'Broker',
    call: 'brokerPostgres',
    use: 'brokerPostgres({ url: env.BROKER_DATABASE_URL })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/broker-postgres': PACKAGE_RANGE },
    appEnv: [
      {
        name: 'BROKER_DATABASE_URL',
        schema: 't.String()',
        example: 'postgres://postgres:postgres@localhost:5432/broker',
      },
    ],
    adds: {
      tables: ["the 'temenos_broker' schema, created in the broker database when the app starts"],
    },
  },
  {
    name: 'nats',
    package: '@temenosjs/nats',
    summary: 'Events between the services of a system, on NATS JetStream (production)',
    provides: 'Broker',
    call: 'nats',
    use: 'nats()',
    position: 'before-modules',
    dependencies: { '@temenosjs/nats': PACKAGE_RANGE },
    env: [{ name: 'NATS_URL', example: 'nats://localhost:4222' }],
    adds: {},
  },
  {
    name: 'gateway',
    package: '@temenosjs/gateway',
    summary: 'One public entry point for a system: routes to its services, auth once, rate limits',
    provides: 'Gateway',
    call: 'gateway',
    use: "gateway({ routes: { '/catalog': 'catalog' } })",
    position: 'end',
    dependencies: { '@temenosjs/gateway': PACKAGE_RANGE },
    adds: { routes: ['/<prefix>/* for each service in routes'] },
  },
  {
    name: 'bullmq',
    package: '@temenosjs/bullmq',
    summary: 'Durable jobs on Redis (BullMQ)',
    provides: 'Queue',
    call: 'bullmq',
    use: 'bullmq()',
    position: 'before-modules',
    dependencies: { '@temenosjs/bullmq': PACKAGE_RANGE },
    env: [REDIS_URL],
    adds: {},
  },
  {
    name: 'sqs',
    package: '@temenosjs/sqs',
    summary:
      'Durable jobs on Amazon SQS (no cancel by key; cron runs on a timer and the database lock)',
    provides: 'Queue',
    call: 'sqs',
    use: 'sqs()',
    position: 'before-modules',
    dependencies: { '@temenosjs/sqs': PACKAGE_RANGE, '@aws-sdk/client-sqs': '^3' },
    env: [
      {
        name: 'AWS_REGION',
        example: 'ap-south-1',
        comment: 'credentials come from the usual AWS places',
      },
    ],
    adds: {},
  },
  {
    name: 'cloudflare-kv',
    package: '@temenosjs/cloudflare-kv',
    summary:
      'Cache in Cloudflare Workers KV (eventually consistent; no shared counters, so rate limits stay per instance)',
    provides: 'Cache',
    call: 'cloudflareKv',
    use: "cloudflareKv({ accountId: 'your-account-id', namespaceId: 'your-namespace-id' })",
    position: 'before-modules',
    dependencies: { '@temenosjs/cloudflare-kv': PACKAGE_RANGE },
    env: [
      { name: 'CLOUDFLARE_API_TOKEN', example: 'a token with Workers KV Storage read and write' },
    ],
    adds: {},
  },
  {
    name: 'memcached',
    package: '@temenosjs/memcached',
    summary: 'Cache, rate limits and webhook replay shared by every instance, on Memcached',
    provides: 'Cache',
    call: 'memcached',
    use: 'memcached()',
    position: 'before-modules',
    dependencies: { '@temenosjs/memcached': PACKAGE_RANGE, memjs: '^1.3' },
    env: [{ name: 'MEMCACHED_SERVERS', example: 'localhost:11211' }],
    adds: {},
  },
  {
    name: 'meilisearch',
    package: '@temenosjs/meilisearch',
    summary: 'Full-text search in Meilisearch (search.query, indexOn, removeOn)',
    provides: 'Search',
    call: 'meilisearch',
    use: 'meilisearch()',
    position: 'before-modules',
    dependencies: { '@temenosjs/meilisearch': PACKAGE_RANGE },
    env: [
      { name: 'MEILISEARCH_URL', example: 'http://localhost:7700' },
      {
        name: 'MEILISEARCH_API_KEY',
        example: '',
        comment: 'the master key or a key with search and write rights',
      },
    ],
    adds: {},
  },
  {
    name: 'typesense',
    package: '@temenosjs/typesense',
    summary: 'Full-text search in Typesense (search.query, indexOn, removeOn)',
    provides: 'Search',
    call: 'typesense',
    use: 'typesense()',
    position: 'before-modules',
    dependencies: { '@temenosjs/typesense': PACKAGE_RANGE },
    env: [
      { name: 'TYPESENSE_URL', example: 'http://localhost:8108' },
      { name: 'TYPESENSE_API_KEY', example: '' },
    ],
    adds: {},
  },
  {
    name: 'stripe',
    package: '@temenosjs/stripe',
    summary:
      'Payments and subscriptions on Stripe (payments.checkout, subscriptions.start, webhook route, events)',
    provides: 'Payments',
    call: 'stripe',
    use: 'stripe()',
    position: 'before-modules',
    dependencies: { '@temenosjs/stripe': PACKAGE_RANGE },
    env: [
      { name: 'STRIPE_SECRET_KEY', example: 'sk_test_...' },
      {
        name: 'STRIPE_WEBHOOK_SECRET',
        example: 'whsec_...',
        comment: 'the signing secret of the endpoint POST /payments/webhook',
      },
    ],
    adds: {},
  },
  {
    name: 'razorpay',
    package: '@temenosjs/razorpay',
    summary:
      'Payments and subscriptions on Razorpay (payments.checkout, subscriptions.start, webhook route, events)',
    provides: 'Payments',
    call: 'razorpay',
    use: 'razorpay()',
    position: 'before-modules',
    dependencies: { '@temenosjs/razorpay': PACKAGE_RANGE },
    env: [
      { name: 'RAZORPAY_KEY_ID', example: 'rzp_test_...' },
      { name: 'RAZORPAY_KEY_SECRET', example: '' },
      {
        name: 'RAZORPAY_WEBHOOK_SECRET',
        example: '',
        comment: 'the secret set on the webhook POST /payments/webhook',
      },
    ],
    adds: {},
  },
  {
    name: 'paypal',
    package: '@temenosjs/paypal',
    summary: 'Payments with PayPal (payments.checkout, webhook route, events)',
    provides: 'Payments',
    call: 'paypal',
    use: 'paypal()',
    position: 'before-modules',
    dependencies: { '@temenosjs/paypal': PACKAGE_RANGE },
    env: [
      { name: 'PAYPAL_CLIENT_ID', example: '' },
      { name: 'PAYPAL_CLIENT_SECRET', example: '' },
      {
        name: 'PAYPAL_WEBHOOK_ID',
        example: '',
        comment: 'the id PayPal shows for the webhook POST /payments/webhook',
      },
      { name: 'PAYPAL_ENVIRONMENT', example: 'sandbox', comment: 'sandbox or live' },
    ],
    adds: {},
  },
  {
    name: 'paddle',
    package: '@temenosjs/paddle',
    summary:
      'Payments and subscriptions with Paddle, which also handles sales tax and VAT (payments.checkout, subscriptions.start, checkout page, webhook route, events)',
    provides: 'Payments',
    call: 'paddle',
    use: 'paddle()',
    position: 'before-modules',
    dependencies: { '@temenosjs/paddle': PACKAGE_RANGE },
    env: [
      { name: 'PADDLE_API_KEY', example: 'pdl_sdbx_apikey_...' },
      {
        name: 'PADDLE_CLIENT_TOKEN',
        example: 'test_...',
        comment: 'a client-side token, for the checkout page',
      },
      {
        name: 'PADDLE_WEBHOOK_SECRET',
        example: 'pdl_ntfset_...',
        comment: 'the secret key of the notification destination POST /payments/webhook',
      },
    ],
    adds: {},
  },
  {
    name: 'mollie',
    package: '@temenosjs/mollie',
    summary:
      'Payments with Mollie: iDEAL, Bancontact, cards and more (payments.checkout, webhook route, events)',
    provides: 'Payments',
    call: 'mollie',
    use: 'mollie()',
    position: 'before-modules',
    dependencies: { '@temenosjs/mollie': PACKAGE_RANGE },
    env: [
      { name: 'MOLLIE_API_KEY', example: 'test_...' },
      { name: 'MOLLIE_WEBHOOK_SECRET', example: '', comment: 'make one up: openssl rand -hex 32' },
      {
        name: 'APP_URL',
        example: 'https://your-app.example.com',
        comment: 'the public address of this app; Mollie calls it',
      },
    ],
    adds: {},
  },
  {
    name: 'cashfree',
    package: '@temenosjs/cashfree',
    summary:
      'Payments with Cashfree Payment Links: UPI, cards, net banking (payments.checkout, webhook route, events)',
    provides: 'Payments',
    call: 'cashfree',
    use: 'cashfree()',
    position: 'before-modules',
    dependencies: { '@temenosjs/cashfree': PACKAGE_RANGE },
    env: [
      { name: 'CASHFREE_CLIENT_ID', example: '' },
      {
        name: 'CASHFREE_CLIENT_SECRET',
        example: '',
        comment: 'also signs the webhook POST /payments/webhook',
      },
      { name: 'CASHFREE_ENVIRONMENT', example: 'sandbox', comment: 'sandbox or live' },
    ],
    adds: {},
  },
  {
    name: 'paystack',
    package: '@temenosjs/paystack',
    summary:
      'Payments with Paystack: cards, bank transfer, USSD, mobile money (payments.checkout, webhook route, events)',
    provides: 'Payments',
    call: 'paystack',
    use: 'paystack()',
    position: 'before-modules',
    dependencies: { '@temenosjs/paystack': PACKAGE_RANGE },
    env: [
      { name: 'PAYSTACK_SECRET_KEY', example: 'sk_test_...' },
      {
        name: 'PAYSTACK_WEBHOOK_SECRET',
        example: 'whsec_...',
        comment: 'the webhook signing secret, for POST /payments/webhook',
      },
    ],
    adds: {},
  },
  {
    name: 'anthropic',
    package: '@temenosjs/anthropic',
    summary: 'Claude models for ai.generate and ai.stream (structured output, refusal fallbacks)',
    provides: 'Ai',
    call: 'anthropic',
    use: 'anthropic()',
    position: 'before-modules',
    dependencies: { '@temenosjs/anthropic': PACKAGE_RANGE },
    env: [{ name: 'ANTHROPIC_API_KEY', example: 'sk-ant-...' }],
    adds: {},
  },
  {
    name: 'openai',
    package: '@temenosjs/openai',
    summary: 'OpenAI models for ai.generate and ai.stream (Responses API, structured output)',
    provides: 'Ai',
    call: 'openai',
    use: 'openai()',
    position: 'before-modules',
    dependencies: { '@temenosjs/openai': PACKAGE_RANGE },
    env: [{ name: 'OPENAI_API_KEY', example: 'sk-...' }],
    adds: {},
  },
  {
    name: 'posthog',
    package: '@temenosjs/posthog',
    summary: 'Feature flags from PostHog (flags.enabled, flags.value), with experiment events',
    provides: 'Flags',
    call: 'posthog',
    use: 'posthog()',
    position: 'before-modules',
    dependencies: { '@temenosjs/posthog': PACKAGE_RANGE },
    env: [
      {
        name: 'POSTHOG_PROJECT_TOKEN',
        example: '',
        comment: 'phc_...; empty: flags are read from FLAG_<NAME> variables',
      },
      {
        name: 'POSTHOG_SECRET_KEY',
        example: '',
        comment: 'optional, phs_...: works flags out in the process, with no request per person',
      },
      { name: 'POSTHOG_HOST', example: 'https://us.i.posthog.com' },
    ],
    adds: {},
  },
  {
    name: 'launchdarkly',
    package: '@temenosjs/launchdarkly',
    summary: 'Feature flags from LaunchDarkly (flags.enabled, flags.value), streamed to the app',
    provides: 'Flags',
    call: 'launchdarkly',
    use: 'launchdarkly()',
    position: 'before-modules',
    dependencies: { '@temenosjs/launchdarkly': PACKAGE_RANGE },
    env: [
      {
        name: 'LAUNCHDARKLY_SDK_KEY',
        example: '',
        comment: 'sdk-...; empty: flags are read from FLAG_<NAME> variables',
      },
    ],
    adds: {},
  },
  {
    name: 'opentelemetry',
    package: '@temenosjs/opentelemetry',
    summary: 'Traces requests, outgoing calls, transactions and jobs; sends them over OTLP',
    provides: 'Tracing',
    call: 'opentelemetry',
    use: 'opentelemetry()',
    position: 'first',
    dependencies: { '@temenosjs/opentelemetry': PACKAGE_RANGE },
    env: [
      { name: 'OTEL_SERVICE_NAME', example: 'my-app' },
      { name: 'OTEL_EXPORTER_OTLP_ENDPOINT', example: 'http://localhost:4318' },
      { name: 'OTEL_EXPORTER_OTLP_HEADERS', example: '', comment: 'optional: e.g. x-api-key=...' },
    ],
    adds: {},
  },
  {
    name: 'server-timing',
    package: '@temenosjs/server-timing',
    summary: 'Server-Timing header: how long each phase of a request took, in the browser',
    provides: 'ServerTiming',
    call: 'serverTiming',
    use: 'serverTiming()',
    position: 'before-modules',
    dependencies: { '@temenosjs/server-timing': PACKAGE_RANGE },
    adds: {},
  },
  {
    name: 'jobs-dashboard',
    package: '@temenosjs/jobs-dashboard',
    summary: 'A page to see, retry and cancel jobs, crons and failed messages (/admin/jobs)',
    provides: 'JobsDashboard',
    call: 'jobsDashboard',
    use: 'jobsDashboard({ password: env.JOBS_DASHBOARD_PASSWORD })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/jobs-dashboard': PACKAGE_RANGE },
    appEnv: [
      {
        name: 'JOBS_DASHBOARD_PASSWORD',
        schema: 't.String({ minLength: 16, secret: true })',
        example: 'local-only-password',
      },
    ],
    adds: { routes: ['/admin/jobs (job dashboard, behind a password)'] },
  },
  {
    name: 'webhooks',
    package: '@temenosjs/webhooks',
    summary:
      "Outgoing webhooks: your events, signed and retried, to your customers' own addresses, with a delivery log",
    provides: 'Webhooks',
    needs: ['drizzle'],
    call: 'webhooks',
    use: 'webhooks(webhookOptions)',
    position: 'before-modules',
    imports: [{ from: 'webhooks/webhooks', local: true, names: ['webhookOptions'] }],
    dependencies: { '@temenosjs/webhooks': PACKAGE_RANGE },
    env: [
      {
        name: 'ENCRYPTION_KEY',
        example: '',
        comment: 'encrypts stored secrets; make one with: openssl rand -base64 32',
      },
    ],
    templates: ['webhooks'],
    schemaExport: 'webhooks/webhooks.schema',
    notes: [
      'Set ENCRYPTION_KEY: the app does not start without it (openssl rand -base64 32).',
      'List the events customers can receive in src/webhooks/webhooks.ts.',
      'Create the tables: tmn db generate, then tmn db migrate.',
      'Give drizzle() an outboxTable() if it has none, so an event is not lost when the app stops before it is queued.',
    ],
    adds: {
      tables: ['webhook_endpoints', 'webhook_deliveries'],
      events: ['webhooks.endpoint-disabled'],
    },
  },
  {
    name: 'rabbitmq',
    package: '@temenosjs/rabbitmq',
    summary:
      'Durable jobs on RabbitMQ (no cancel by key; cron runs on a timer and the database lock)',
    provides: 'Queue',
    call: 'rabbitmq',
    use: 'rabbitmq()',
    position: 'before-modules',
    dependencies: { '@temenosjs/rabbitmq': PACKAGE_RANGE, amqplib: '^2' },
    env: [{ name: 'RABBITMQ_URL', example: 'amqp://user:password@localhost:5672' }],
    adds: {},
  },
  {
    name: 'redis',
    package: '@temenosjs/redis',
    summary: 'Cache, rate limits, webhook replay and realtime messages shared by every instance',
    provides: 'Cache',
    call: 'redis',
    use: 'redis({ optional: true })',
    position: 'before-modules',
    dependencies: { '@temenosjs/redis': PACKAGE_RANGE },
    env: [{ ...REDIS_URL, comment: 'optional: without it the cache lives in memory' }],
    adds: {},
  },
  {
    name: 'resend',
    package: '@temenosjs/resend',
    summary: 'Sends mail through Resend',
    provides: 'Mail',
    call: 'resend',
    use: 'resend({ from: env.MAIL_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/resend': PACKAGE_RANGE },
    appEnv: [{ name: 'MAIL_FROM', schema: 't.String()', example: '' }],
    env: [{ name: 'RESEND_API_KEY', example: '' }],
    adds: {},
  },
  {
    name: 'sendgrid',
    package: '@temenosjs/sendgrid',
    summary: 'Sends mail through Twilio SendGrid',
    provides: 'Mail',
    call: 'sendgrid',
    use: 'sendgrid({ from: env.MAIL_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/sendgrid': PACKAGE_RANGE },
    appEnv: [{ name: 'MAIL_FROM', schema: 't.String()', example: '' }],
    env: [{ name: 'SENDGRID_API_KEY', example: '' }],
    adds: {},
  },
  {
    name: 'ses',
    package: '@temenosjs/ses',
    summary: 'Sends mail through Amazon SES',
    provides: 'Mail',
    call: 'ses',
    use: 'ses({ from: env.MAIL_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/ses': PACKAGE_RANGE, '@aws-sdk/client-sesv2': '^3' },
    appEnv: [{ name: 'MAIL_FROM', schema: 't.String()', example: '' }],
    env: [
      {
        name: 'AWS_REGION',
        example: 'ap-south-1',
        comment: 'credentials come from the usual AWS places',
      },
    ],
    adds: {},
  },
  {
    name: 'postmark',
    package: '@temenosjs/postmark',
    summary: 'Sends mail through Postmark',
    provides: 'Mail',
    call: 'postmark',
    use: 'postmark({ from: env.MAIL_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/postmark': PACKAGE_RANGE },
    appEnv: [{ name: 'MAIL_FROM', schema: 't.String()', example: '' }],
    env: [{ name: 'POSTMARK_SERVER_TOKEN', example: '' }],
    adds: {},
  },
  {
    name: 'mailgun',
    package: '@temenosjs/mailgun',
    summary: 'Sends mail through Mailgun',
    provides: 'Mail',
    call: 'mailgun',
    use: 'mailgun({ from: env.MAIL_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/mailgun': PACKAGE_RANGE },
    appEnv: [{ name: 'MAIL_FROM', schema: 't.String()', example: '' }],
    env: [
      { name: 'MAILGUN_API_KEY', example: '' },
      { name: 'MAILGUN_DOMAIN', example: 'mg.example.com' },
    ],
    adds: {},
  },
  {
    name: 'brevo',
    package: '@temenosjs/brevo',
    summary: 'Sends mail through Brevo (once Sendinblue)',
    provides: 'Mail',
    call: 'brevo',
    use: 'brevo({ from: env.MAIL_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/brevo': PACKAGE_RANGE },
    appEnv: [{ name: 'MAIL_FROM', schema: 't.String()', example: '' }],
    env: [{ name: 'BREVO_API_KEY', example: '' }],
    adds: {},
  },
  {
    name: 'smtp',
    package: '@temenosjs/smtp',
    summary: 'Sends mail through any SMTP server (Gmail, Zoho, your own)',
    provides: 'Mail',
    call: 'smtp',
    use: 'smtp({ from: env.MAIL_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/smtp': PACKAGE_RANGE, nodemailer: '^10' },
    devDependencies: { '@types/nodemailer': '^8' },
    appEnv: [{ name: 'MAIL_FROM', schema: 't.String()', example: '' }],
    env: [{ name: 'SMTP_URL', example: 'smtp://user:password@smtp.example.com:587' }],
    adds: {},
  },
  {
    name: 'twilio',
    package: '@temenosjs/twilio',
    summary: 'Sends SMS through Twilio',
    provides: 'Sms',
    call: 'twilio',
    use: 'twilio({ from: env.TWILIO_FROM })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/twilio': PACKAGE_RANGE },
    appEnv: [{ name: 'TWILIO_FROM', schema: 't.String()', example: '' }],
    env: [
      { name: 'TWILIO_ACCOUNT_SID', example: '' },
      { name: 'TWILIO_AUTH_TOKEN', example: '' },
    ],
    adds: {},
  },
  {
    name: 'msg91',
    package: '@temenosjs/msg91',
    summary: 'Sends SMS through MSG91',
    provides: 'Sms',
    call: 'msg91',
    use: 'msg91()',
    position: 'before-modules',
    dependencies: { '@temenosjs/msg91': PACKAGE_RANGE },
    env: [{ name: 'MSG91_AUTH_KEY', example: '' }],
    adds: {},
  },
  {
    name: 'web-push',
    package: '@temenosjs/web-push',
    summary: 'Push notifications to browsers',
    provides: 'Push',
    call: 'webPush',
    use: 'webPush({ subject: env.PUSH_SUBJECT })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/web-push': PACKAGE_RANGE },
    appEnv: [{ name: 'PUSH_SUBJECT', schema: 't.String()', example: 'mailto:help@example.com' }],
    env: [
      {
        name: 'VAPID_PUBLIC_KEY',
        example: '',
        comment: 'make both with: bunx @temenosjs/web-push',
      },
      { name: 'VAPID_PRIVATE_KEY', example: '' },
    ],
    adds: {},
  },
  {
    name: 'fcm',
    package: '@temenosjs/fcm',
    summary: 'Push notifications to iOS, Android and browsers through Firebase',
    provides: 'Push',
    call: 'fcm',
    use: 'fcm()',
    position: 'before-modules',
    dependencies: { '@temenosjs/fcm': PACKAGE_RANGE },
    env: [
      {
        name: 'FCM_CREDENTIALS',
        example: '',
        comment: 'the JSON of a Firebase service account key',
      },
    ],
    adds: {},
  },
  {
    name: 's3',
    package: '@temenosjs/s3',
    summary: 'File storage in an S3-compatible bucket',
    provides: 'Storage',
    call: 's3',
    use: 's3({ bucket: env.S3_BUCKET })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/s3': PACKAGE_RANGE },
    appEnv: [{ name: 'S3_BUCKET', schema: 't.String()', example: '' }],
    env: [
      { name: 'S3_ACCESS_KEY_ID', example: '' },
      { name: 'S3_SECRET_ACCESS_KEY', example: '' },
    ],
    adds: {},
  },
  {
    name: 'gcs',
    package: '@temenosjs/gcs',
    summary: 'File storage in a Google Cloud Storage bucket',
    provides: 'Storage',
    call: 'gcs',
    use: 'gcs({ bucket: env.GCS_BUCKET })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/gcs': PACKAGE_RANGE },
    appEnv: [{ name: 'GCS_BUCKET', schema: 't.String()', example: '' }],
    env: [{ name: 'GCS_CREDENTIALS', example: '' }],
    adds: {},
  },
  {
    name: 'azure-blob',
    package: '@temenosjs/azure-blob',
    summary: 'File storage in an Azure Blob Storage container',
    provides: 'Storage',
    call: 'azureBlob',
    use: 'azureBlob({ container: env.AZURE_CONTAINER })',
    position: 'before-modules',
    imports: [ENV],
    dependencies: { '@temenosjs/azure-blob': PACKAGE_RANGE },
    appEnv: [{ name: 'AZURE_CONTAINER', schema: 't.String()', example: '' }],
    env: [
      { name: 'AZURE_STORAGE_ACCOUNT', example: '' },
      { name: 'AZURE_STORAGE_KEY', example: '' },
    ],
    adds: {},
  },
  {
    name: 'sentry',
    package: '@temenosjs/sentry',
    summary: 'Reports unexpected errors, failed jobs and failed listeners to Sentry',
    provides: 'ErrorTracker',
    call: 'sentry',
    use: 'sentry()',
    position: 'first',
    dependencies: { '@temenosjs/sentry': PACKAGE_RANGE },
    env: [{ name: 'SENTRY_DSN', example: '', comment: 'without it nothing is sent' }],
    adds: {},
  },
]

/** The plugin with this name, or with this package name. */
export const findPlugin = (name: string): PluginSpec | undefined =>
  PLUGINS.find((p) => p.name === name || p.package === name)

/** A development tool `tmn add` knows (ADR-094): a devDependency named in `tools` of `temenos.config.ts`. */
export interface ToolSpec {
  name: string
  package: string
  summary: string
  /** The version range added to devDependencies. */
  range: string
  /** Its guide on the docs site, e.g. `/guides/devtools`. */
  guide: string
  /** What the app itself needs at run time, added to `dependencies` (kept by `tmn remove`). */
  dependencies?: Readonly<Record<string, string>>
  /** More devDependencies (types), added with the tool and kept by `tmn remove`. */
  devDependencies?: Readonly<Record<string, string>>
  /** Turn on JSX in `tsconfig.json` (`"jsx": "react-jsx"`). */
  jsx?: true
  /** The tool writes `.env.local`: make sure git ignores it. */
  envLocal?: true
  /** Lines shown after the changes. */
  notes?: readonly string[]
}

export const TOOLS: readonly ToolSpec[] = [
  {
    name: 'devtools',
    package: '@temenosjs/devtools',
    summary: 'Development only: `tmn env` and an env editor dashboard served by `tmn dev`',
    range: PACKAGE_RANGE,
    guide: '/guides/devtools',
    envLocal: true,
    notes: ['development only: nothing is added to src/, and tmn build never includes it.'],
  },
  {
    name: 'react-email',
    package: '@temenosjs/react-email',
    summary:
      'React Email for mail templates: a preview of every template in `tmn dev`, and `tmn mail`',
    range: PACKAGE_RANGE,
    guide: '/guides/mail#preview',
    // react-email is the components and render() in one package since React Email 6; temenos renders
    // through @react-email/render (its optional peer), so it is named too
    dependencies: {
      'react-email': '^6.11.0',
      '@react-email/render': '^2.3.0',
      react: '^19.0.0',
      'react-dom': '^19.0.0',
    },
    devDependencies: { '@types/react': '^19.0.0' },
    jsx: true,
    notes: [
      "write templates in src/**/*.mail.tsx with components from 'react-email' (Html, Button, Text, ...).",
      'the preview runs only under tmn dev; the app never imports @temenosjs/react-email.',
    ],
  },
]

export const findTool = (name: string): ToolSpec | undefined =>
  TOOLS.find((t) => t.name === name || t.package === name)
