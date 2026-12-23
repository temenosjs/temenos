// Public API: exactly DESIGN §3. Everything else is internal.

// The type of a schema's value (`Static<typeof Book>`), so app code needs no direct TypeBox import.
export type { Static } from '@sinclair/typebox'
export {
  AiError,
  type AiFailure,
  type AiGenerateOptions,
  type AiResult,
  type AiStream,
  type AiStreamOptions,
  ai,
} from './ai'
export {
  type ConcurrencyLimitOptions,
  type CorsOptions,
  type CreateAppOptions,
  type CsrfOptions,
  createApp,
  type DocsOptions,
  type LoggerOptions,
  type OperationsOptions,
  type OpsRouteOptions,
  type OutboxOptions,
  type RateLimitApiKey,
  type RateLimitBy,
  type RateLimitEntry,
  type RateLimitOptions,
  type RateLimitRequest,
  type RateLimitSetting,
  type RunWithContextOptions,
  runWithContext,
  type ScanInfo,
  type SecurityOptions,
  type ServiceIdentity,
  type StorageOptions,
} from './app'
export { type AuditPage, type AuditQuery, type AuditRecordOptions, audit } from './audit'
export {
  type BackgroundJob,
  type BackgroundJobSummary,
  type BackgroundList,
  background,
  type FailedMessage,
} from './background'
export { cache, type MemoryCacheOptions, memoryCache } from './cache'
export {
  type AuthUser,
  type CurrentEvent,
  type CurrentRequest,
  currentEvent,
  currentRequest,
  currentTenant,
  currentUser,
  withTenant,
} from './context'
export { type DatabaseOptions, database, queryStarted, transaction } from './database'
// Types a plugin's own declarations have to name when it builds routes with `routes()` (ADR-031).
export type { Duration } from './duration'
export type { CacheOptions, ErrorBody, ErrorResponses, ErrorsInput } from './elysia/macros'
export type { MessageLimitOptions } from './elysia/ws'
export { type DefineEnvOptions, defineEnv, type Env } from './env'
export * from './errors'
export {
  type AlsoAs,
  type CommandDefinition,
  type CommandOptions,
  command,
  type EventDefinition,
  type EventOptions,
  emit,
  event,
  handle,
  type ListenerOptions,
  on,
  send,
} from './events'
export { defineFlag, envFlags, type FlagDefinition, flags } from './flags'
export {
  type CircuitBreaker,
  type CircuitBreakerOptions,
  CircuitOpenError,
  type CircuitState,
  circuitBreaker,
  type HttpClient,
  type HttpClientOptions,
  HttpError,
  type HttpErrorReason,
  type HttpOptions,
  type HttpResponse,
  type HttpRetry,
  http,
} from './http'
export type { I18nOptions } from './i18n'
export {
  type CronDefinition,
  type CronOptions,
  type CronRun,
  cron,
  type JobDefinition,
  type JobOptions,
  type JobRetryOptions,
  job,
  type QueueAddOptions,
  queue,
} from './jobs'
export {
  type LogFormat,
  type Logger,
  type LogLevel,
  type LogLevelSetting,
  type LogRecord,
  type LogSink,
  logger,
  setLogLevel,
} from './logger'
export {
  type MailAddressing,
  type MailTemplate,
  mail,
  mailTemplate,
  type PlainMail,
  type RenderedMail,
  renderMail,
  type TemplateMail,
} from './mail'
export {
  type Counter,
  type Gauge,
  type Histogram,
  type HistogramOptions,
  type MetricLabels,
  type MetricOptions,
  metrics,
} from './metrics'
export {
  defineNotification,
  type EmailContent,
  type NotificationChannels,
  type NotificationDefinition,
  type NotificationOptions,
  type NotificationsOptions,
  type NotificationUser,
  type NotifyOptions,
  notifications,
  notify,
  type PushContent,
} from './notifications'
export type { ProviderChoice, StartSubscription } from './payments'
export {
  definePlans,
  PaymentFailed,
  PaymentRefunded,
  PaymentSucceeded,
  payments,
  SubscriptionChanged,
  SubscriptionPaid,
  SubscriptionPaymentFailed,
  subscriptions,
} from './payments'
export * from './plugins'
export {
  type ReadModel,
  type ReadModelApi,
  type ReadModelOptions,
  readModel,
} from './read-models'
export {
  type ChannelDefinition,
  defineChannel,
  memoryPresence,
  type PublishOptions,
  realtime,
  type StreamOptions,
} from './realtime'
export type { GuardContext, RouteGuard } from './routes/guard'
export { type RoutesOptions, routes } from './routes/routes'
export {
  defineSaga,
  type Saga,
  type SagaApi,
  type SagaOptions,
  type SagaStepContext,
  type SagaStepOptions,
  type SagaWait,
  type SagaWaitStepOptions,
} from './sagas'
export { t } from './schemas/t'
export {
  defineIndex,
  type IndexOptions,
  indexOn,
  removeOn,
  type SearchQuery,
  type SearchResult,
  search,
} from './search'
export type { Size } from './size'
export { type SmsMessage, sms } from './sms'
export { type PutOptions, type StoredObject, storage } from './storage'
export {
  type MembershipCheck,
  requireMembership,
  requireTenant,
  type TenantResolver,
  tenantFromHeader,
  tenantFromPath,
  tenantFromSubdomain,
  tenantFromUser,
} from './tenant'
export {
  verifyWebhook,
  type WebhookGuard,
  type WebhookOptions,
  type WebhookProvider,
} from './webhook'
