import type { AuthUser } from '../context'

/**
 * A service contract: the small interface an app depends on and a provider plugin implements
 * (DESIGN §14). Contracts stay minimal; additions are optional methods.
 */
export interface Contract<Name extends string = string, Implementation = unknown> {
  readonly name: Name
  /** Contract version. A breaking change ships as a new version next to the old one. */
  readonly version: number
  /** Type-only: the shape a provider implements. */
  readonly '~implementation'?: Implementation
}

/** The implementation type of a contract. */
export type ImplementationOf<C extends Contract> = NonNullable<C['~implementation']>

const contract = <Implementation, const Name extends string>(
  name: Name,
): Contract<Name, Implementation> => ({
  name,
  version: 1,
})

/** What a mail provider is asked to send: the rendered message, after templates have run. */
export interface MailMessage {
  to: string | readonly string[]
  subject: string
  html?: string
  text?: string
  from?: string
  replyTo?: string
  /** Same value on every retry of one queued mail; a provider that supports it prevents duplicates. */
  idempotencyKey?: string
  template?: string
  props?: Record<string, unknown>
}

export interface MailProvider {
  /**
   * Sends one email. The framework has already rendered any template: a provider gets `html` and/or
   * `text`. `template` and `props` are only informational (they let a test fake assert on them).
   * Throw to report a failure; `mail.queue` retries it.
   */
  send(message: MailMessage): Promise<{ id?: string } | undefined>
}

export interface SmsProvider {
  send(message: {
    to: string
    template: string
    variables?: Record<string, string>
  }): Promise<{ id?: string } | undefined>
}

/** Where a push notification is delivered: one browser or one phone of a user. */
export interface PushDevice {
  /** A hash of `token`: the same device registered twice is one device. */
  readonly id: string
  readonly userId: string
  readonly platform: 'web' | 'ios' | 'android'
  /** The registration token of the app on a phone, or the endpoint URL of a browser's subscription. */
  readonly token: string
  /** The keys of a browser's push subscription, which encrypt what is sent to it; `null` for a phone. */
  readonly keys: { readonly p256dh: string; readonly auth: string } | null
  /** When it was last registered. */
  readonly updatedAt: Date
}

/** What a push provider is asked to show on a device. */
export interface PushMessage {
  title: string
  body?: string
  /** Opened when the person taps the notification: a path of your app or a full URL. */
  url?: string
  /** A second message with the same tag replaces the first on the device. */
  tag?: string
  /** Extra values for the app's own code. */
  data?: Record<string, string>
}

/**
 * Sends push notifications (`@temenosjs/web-push`, `@temenosjs/fcm`).
 *
 * @experimental The provider contract may change in a 1.x minor while more providers ship
 * (ADR-159). `notify()` in app code is stable.
 */
export interface PushProvider {
  /**
   * Sends one message to one device. Resolve `{ gone: true }` when the service says the device no
   * longer exists (the app was removed, the permission withdrawn): it is then forgotten. Throw for
   * any other failure; it is tried again.
   */
  send(
    device: PushDevice,
    message: PushMessage,
  ): Promise<{ id?: string; gone?: boolean } | undefined>
  /**
   * Whether this provider can send to such a device. Asked before one is stored; `false` answers
   * the client `400`. Optional: without it every device is accepted.
   */
  accepts?(device: Pick<PushDevice, 'platform' | 'token' | 'keys'>): boolean
  /** The public key a browser needs to subscribe (web push), served by the notification routes. */
  readonly publicKey?: string
}

/** The ways a notification reaches someone. */
export type NotificationChannel = 'inApp' | 'email' | 'sms' | 'push'

/** A stored notification: what a person's in-app list shows. */
export interface NotificationRecord {
  /** A UUIDv7, so ids sort by time. */
  readonly id: string
  readonly userId: string
  /** The tenant it was sent in, or `null`. */
  readonly tenantId: string | null
  /** The notification's name (`defineNotification(name)`). */
  readonly type: string
  readonly title: string
  readonly body: string | null
  readonly url: string | null
  /** The data `notify()` was given, as JSON. */
  readonly data: unknown
  /** `false` for a row kept only to remember its `dedupeKey`: never listed or counted. */
  readonly inApp: boolean
  /** Unique per user when set: a second record with the same key is not stored. */
  readonly dedupeKey: string | null
  readonly readAt: Date | null
  readonly createdAt: Date
}

/** One choice a person made: a channel of a category turned on or off. */
export interface NotificationPreference {
  readonly userId: string
  readonly category: string
  readonly channel: NotificationChannel
  readonly enabled: boolean
}

/** Whose notifications: those of the tenant and those sent in no tenant; with `null`, only the latter. */
export interface NotificationOwner {
  readonly userId: string
  readonly tenantId: string | null
}

/**
 * Keeps notifications, preferences and push devices, offered by a database plugin given their
 * tables (`notificationTables()` from `@temenosjs/drizzle`). Every method takes the open
 * transaction's handle first, or `undefined` outside one. Without a store they are kept in memory
 * (lost on restart).
 */
export interface NotificationStore {
  /** Stores records, leaving out those whose `(userId, dedupeKey)` exists; resolves the ids stored. */
  insert(tx: unknown, records: readonly NotificationRecord[]): Promise<string[]>
  /** In-app notifications, newest first; with `before`, those older than that id. */
  list(
    tx: unknown,
    options: NotificationOwner & { unread?: boolean; before?: string; limit: number },
  ): Promise<NotificationRecord[]>
  /** How many in-app notifications are unread. */
  unread(tx: unknown, owner: NotificationOwner): Promise<number>
  /** Marks unread ones read (all, or only `ids`); resolves how many changed. */
  markRead(
    tx: unknown,
    options: NotificationOwner & { ids?: readonly string[]; at: Date },
  ): Promise<number>
  /** Deletes one notification of the owner; `false` when there is none. */
  remove(tx: unknown, options: NotificationOwner & { id: string }): Promise<boolean>
  /** Deletes notifications created before `olderThan`, in every tenant; resolves how many. */
  prune(olderThan: Date): Promise<number>
  /** The choices these people made. */
  preferences(tx: unknown, userIds: readonly string[]): Promise<NotificationPreference[]>
  /** Stores a choice, replacing the earlier one. */
  setPreference(tx: unknown, preference: NotificationPreference): Promise<void>
  /** The devices of these people, most recently registered first. */
  devices(tx: unknown, userIds: readonly string[]): Promise<PushDevice[]>
  /** Stores a device by its `id`; one that belonged to someone else becomes this user's. */
  saveDevice(tx: unknown, device: PushDevice): Promise<void>
  /** Forgets a device of this user; `false` when there is none. */
  removeDevice(tx: unknown, options: { userId: string; id: string }): Promise<boolean>
}

export interface StorageProvider {
  put(
    file: Blob | Uint8Array,
    options?: { key?: string; folder?: string; private?: boolean; contentType?: string },
  ): Promise<{ key: string }>
  get(key: string): Promise<Blob | null>
  delete(key: string): Promise<void>
  signedUrl(key: string, options?: { expiresIn?: number }): Promise<string>
  /** Optional: only providers that can accept a direct upload (S3-compatible) offer it. */
  presignUpload?(
    key: string,
    options?: { expiresIn?: number; contentType?: string; maxSize?: number },
  ): Promise<{ url: string; fields?: Record<string, string> }>
}

export interface CacheProvider {
  get(key: string): Promise<unknown>
  /** `ttl` is in seconds. */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  delete(key: string): Promise<void>
  /**
   * Adds one to a counter and returns the new count, atomically. The first hit creates the counter
   * and sets its time to live (`ttl`, seconds); later hits do not extend it. Rate limits and webhook
   * replay protection are built on it, so a provider that shares state between instances (Redis)
   * makes them hold across instances.
   */
  increment?(key: string, options: { ttl: number }): Promise<number>
  /**
   * Like `increment`, adding `amount` (a whole number, 1 or more) at once. Rate limits with a
   * `cost` use it; without it they call `increment` that many times.
   */
  incrementBy?(key: string, amount: number, options: { ttl: number }): Promise<number>
  /**
   * Reads a counter that `increment` keeps, without changing it: `0` when there is none. Sliding
   * rate-limit windows read the previous window with it; without it they fall back to fixed ones.
   */
  count?(key: string): Promise<number>
}

/** How a job is retried after it throws. Set by `job()`; a provider applies it. */
export interface JobRetry {
  /** Total tries, the first included (3 means the first run and up to 2 retries). */
  attempts: number
  /** `'fixed'`: wait `delay` each time. `'exponential'`: `delay`, then double each time. */
  backoff: 'fixed' | 'exponential'
  /** Seconds before the first retry. */
  delay: number
}

/**
 * Which try of a job a queue provider is running, passed to the `process` handler (ADR-137). The
 * framework compares `attempt` with the job's `retry.attempts` to know when a failure is the last
 * one and runs the job's `onFailure`. A provider that leaves it out still works; `onFailure` then
 * never runs.
 */
export interface JobRun {
  /** 1 for the first try, 2 for the first retry, and so on. */
  attempt: number
  /**
   * Set when the queue failed the job for good without running it, for example after a worker died
   * while running it too many times (ADR-142). The framework then skips the handler and only runs
   * the job's `onFailure` with this error, whatever `attempt` says.
   */
  gaveUp?: Error
}

export interface QueueProvider {
  /**
   * Stores a job to run once, now or later. `delay` is in seconds. `key` names the job so
   * `cancel(key)` can remove it while it waits.
   */
  add(
    job: string,
    payload: unknown,
    options?: { at?: Date; key?: string; delay?: number; retry?: JobRetry },
  ): Promise<void>
  /**
   * Runs `handler` for every job of this name; a thrown error makes the provider retry per `retry`.
   * Pass the try as the second argument (`{ attempt }`, see `JobRun`) so a job's `onFailure` can run.
   */
  process(
    job: string,
    handler: (payload: unknown, run?: JobRun) => Promise<void> | void,
    options?: { retry?: JobRetry },
  ): Promise<void>
  /**
   * Runs `job` on a cron expression, once per occurrence across all instances. Optional: a broker with no
   * scheduler (SQS, RabbitMQ) leaves it out, and `cron()` then runs on a timer behind the database lock.
   */
  schedule?(job: string, cron: string, options?: { timezone?: string }): Promise<void>
  /** Removes every waiting job added with this key. A job already running is not stopped. */
  cancel(key: string): Promise<void>
  /**
   * How many jobs of this name the queue holds now, for `/metrics` (ADR-132). Optional: without
   * it `/metrics` shows no queue depth for the provider. Leave out a figure the queue cannot tell.
   */
  depth?(job: string): Promise<JobDepth>
  /**
   * Reads and changes the jobs the queue holds, for `background.*` and the job dashboard (ADR-160).
   * Optional: a broker that cannot look inside its queues (SQS, RabbitMQ) leaves it out.
   */
  readonly inspect?: JobInspector
}

/**
 * Where a job a queue holds is: due and not taken yet, waiting for a later time (a delay, or the
 * wait before a retry), running, failed for good, or finished (only while the queue keeps it).
 */
export type JobState = 'waiting' | 'delayed' | 'active' | 'failed' | 'done'

/** One job as the queue holds it. */
export interface StoredJob {
  /** The queue's own id of it, unique within its job name. */
  readonly id: string
  /** The job's name. */
  readonly job: string
  readonly state: JobState
  /** Exactly what `add` was given. */
  readonly payload: unknown
  /** Tries made so far, the one running now included. */
  readonly attempts: number
  /** Tries it may make in all, when the queue knows. */
  readonly maxAttempts?: number
  /** The `key` it was added with. */
  readonly key?: string
  readonly createdAt: Date
  /** `delayed`: when it is due. */
  readonly runAt?: Date
  /** When its last try started. */
  readonly startedAt?: Date
  /** `failed` and `done`: when it ended. */
  readonly finishedAt?: Date
  /** What its last try threw. */
  readonly error?: string
}

/** How many jobs ended in one stretch of time. */
export interface JobCounts {
  /** When the stretch starts. */
  readonly at: Date
  /** Jobs that finished well. */
  readonly done: number
  /** Jobs that failed every try. */
  readonly failed: number
}

/** Looks inside a queue. Every method answers for one job name and never throws for one it has not seen. */
export interface JobInspector {
  /**
   * Jobs in one state: `failed` and `done` with the latest to end first, `delayed` with the first
   * due first, the others with the oldest first.
   */
  list(options: {
    job: string
    state: JobState
    limit: number
    offset?: number
  }): Promise<StoredJob[]>
  /** The counts now, when `QueueProvider.depth` reads figures that lag behind. */
  depth?(job: string): Promise<JobDepth>
  /**
   * How many jobs ended since `since`, per stretch of `minutes` (at least the last 24 hours). A
   * stretch starts at a multiple of `minutes` counted from the Unix epoch; one in which nothing
   * ended may be left out. A try that is followed by another is not an end.
   */
  history?(job: string, options: { since: Date; minutes: number }): Promise<JobCounts[]>
  /** One job, or `undefined` when the queue no longer has it. */
  get(job: string, id: string): Promise<StoredJob | undefined>
  /**
   * Runs a `failed` job again, or a `delayed` one now. Resolves `false`, changing nothing, when the
   * job is gone or in another state.
   */
  retry(job: string, id: string): Promise<boolean>
  /**
   * Takes a `waiting`, `delayed` or `failed` job out of the queue, so it never runs (again).
   * Resolves `false`, changing nothing, when it is gone, finished or running.
   */
  remove(job: string, id: string): Promise<boolean>
}

/** What a queue holds for one job name, as `QueueProvider.depth` reports it. */
export interface JobDepth {
  /** Jobs due now that no worker has taken yet. */
  readonly waiting: number
  /** Jobs added with a delay or a time still ahead (and retries waiting for their turn). */
  readonly delayed?: number
  /** Jobs a worker is running now. */
  readonly active?: number
  /** Jobs that failed every try and are still kept by the queue. */
  readonly failed?: number
  /** When the oldest waiting job was due, or `null` when none waits. */
  readonly oldestAt?: Date | null
}

export interface ErrorTrackerProvider {
  capture(error: unknown, context?: Record<string, unknown>): void
}

/** An event waiting in the outbox, as a database provider stores and returns it. */
export interface OutboxEntry {
  readonly id: string
  readonly name: string
  /** JSON data, exactly what `emit` was given (after a JSON round trip). */
  readonly payload: unknown
  readonly requestId: string | null
  readonly userId: string | null
  /**
   * The tenant the event was emitted in, so its listeners run in that tenant (ADR-130). Optional for
   * stores written before it: without it, listeners run with no tenant.
   */
  readonly tenantId?: string | null
  /** Delivery attempts so far, including the one just claimed. */
  readonly attempts: number
  /** Keys of the listeners that already handled this event, so a retry skips them. */
  readonly done: readonly string[]
}

/** What `emit` hands the store to write. */
export type NewOutboxEntry = Pick<
  OutboxEntry,
  'id' | 'name' | 'payload' | 'requestId' | 'userId' | 'tenantId'
>

/**
 * A durable outbox, offered by a database plugin. Rows are written in the business transaction,
 * so an event exists exactly when the data it describes was committed; a relay then delivers them
 * at least once, from any instance (ADR-046).
 */
export interface OutboxStore {
  /** Writes an event as part of `tx` (the transaction handle), or on its own when `tx` is undefined. */
  write(tx: unknown, entry: NewOutboxEntry): Promise<void>
  /**
   * Leases up to `limit` pending events (optionally only `ids`) of the given event `names` that are
   * due, for `leaseMs`, and counts the attempt. Two callers never get the same row: it must use
   * `FOR UPDATE SKIP LOCKED` or an equivalent. A lease that expires makes the row claimable again.
   */
  claim(options: {
    names: readonly string[]
    limit: number
    leaseMs: number
    ids?: readonly string[]
  }): Promise<OutboxEntry[]>
  /** Marks an event delivered. */
  complete(id: string): Promise<void>
  /** Releases an event for another try at `retryAt`, remembering which listeners finished. */
  retry(
    id: string,
    update: { done: readonly string[]; error: string; retryAt: Date },
  ): Promise<void>
  /** Gives up on an event (a dead letter): kept for inspection, never claimed again. */
  fail(id: string, update: { done: readonly string[]; error: string }): Promise<void>
  /**
   * Deletes up to `limit` events delivered before `olderThan` and resolves how many; called until
   * fewer than `limit` go. Never touches an event that is waiting or was given up on. Several
   * instances may call it at the same time. A store without it keeps every row (ADR-155).
   */
  prune?(options: { olderThan: Date; limit: number }): Promise<number>
  /** Events not delivered yet (dead letters not counted), for `/metrics`. */
  backlog?(): Promise<Backlog>
  /** The events given up on (`fail`), for `background.*` and the job dashboard (ADR-160). */
  readonly deadLetters?: {
    /** Latest first. */
    list(options: { limit: number }): Promise<OutboxDeadLetter[]>
    count(): Promise<number>
    /**
     * Makes it due now with its tries back at 0; listeners in `done` stay skipped. Resolves `false`
     * when there is no such dead letter.
     */
    retry(id: string): Promise<boolean>
    /** Deletes it. Resolves `false` when there is no such dead letter. */
    discard(id: string): Promise<boolean>
  }
}

/** An event the outbox gave up on, after its last try failed. */
export interface OutboxDeadLetter extends OutboxEntry {
  /** What the listeners threw on the last try. */
  readonly error: string
  readonly failedAt: Date
}

/** Work waiting: how many, and since when (`null` when nothing waits or it is not known). */
export interface Backlog {
  /** How many are waiting. */
  readonly pending: number
  /** When the oldest of them was stored, or `null`. */
  readonly oldestAt: Date | null
}

/**
 * Messages a service has handled, so a message the broker delivers twice runs once. Offered by a
 * database plugin given an inbox table (`inboxTable()` from `@temenosjs/drizzle`).
 */
export interface InboxStore {
  /**
   * Records that `consumer` handled message `id`, as part of `tx` (the handler's transaction), and
   * resolves `true`; resolves `false` without writing when it was recorded before. Must not
   * throw on a duplicate (an insert that ignores a conflict on `(consumer, id)`).
   */
  record(tx: unknown, consumer: string, id: string): Promise<boolean>
  /** Deletes records older than `olderThan`; resolves how many. */
  prune(olderThan: Date): Promise<number>
}

/** Where a saga is: running a step, waiting for an event, undoing, or finished (the last three). */
export type SagaStatus = 'running' | 'waiting' | 'compensating' | 'done' | 'compensated' | 'failed'

/** One line of a saga's history, shown by `tmn sagas show`. */
export interface SagaLogEntry {
  /** The step, or `''` for the saga itself. */
  readonly step: string
  /** What happened: the step finished, started waiting, got its event, will be tried again, failed, timed out or was undone. */
  readonly outcome: 'done' | 'waiting' | 'received' | 'retry' | 'failed' | 'timeout' | 'undone'
  /** ISO time. */
  readonly at: string
  /** The error, for `retry` and `failed`. */
  readonly error?: string
}

/**
 * The stored state of one saga run (ADR-114). A saga store keeps it whole; the runner changes it
 * only with `update`, which checks `version` so two instances never both move a saga on.
 */
export interface SagaRecord {
  /** The run's id (what `start` returned). */
  readonly id: string
  /** The saga's name (`defineSaga(name)`). */
  readonly name: string
  /** Where the run is. */
  readonly status: SagaStatus
  /**
   * Position of the step being run, waited on or undone, in the saga as it is now (`-1` when there
   * is none). The runner goes by `stepName` and `ran`; this is kept for display.
   */
  readonly step: number
  /**
   * Name of the step being run, waited on or undone, or `null` when there is none. Sagas track
   * steps by name (ADR-135), so a saga whose steps changed while this run was in flight carries
   * on correctly. Missing in runs stored before 1.7, which are read by position.
   */
  readonly stepName?: string | null
  /**
   * Steps whose `run` finished and that are not undone yet, in the order they ran: what an undo
   * walks back, last first. Missing in runs stored before 1.7.
   */
  readonly ran?: readonly string[]
  /** The data the run started with. */
  readonly input: unknown
  /** What each finished step returned (a step that waits: the event's data), by step name. */
  readonly results: Readonly<Record<string, unknown>>
  /** Failed tries of the current step (or its undo). */
  readonly attempts: number
  /** The last error, or why the saga is undoing. */
  readonly error: string | null
  /** When the saga times out, or `null`. */
  readonly deadline: Date | null
  /**
   * When the runner should next look at it: the end of the lease of the instance running it, the
   * next try, or the deadline while it waits. `null` when nothing is due (finished, or waiting
   * without a timeout).
   */
  readonly wakeAt: Date | null
  /** The instance running it now, or `null`. */
  readonly leaseOwner: string | null
  /** Bumped by every `update`. */
  readonly version: number
  /** The request that started it. */
  readonly requestId: string | null
  /** The user it was started for; its steps run as that user. */
  readonly actor: string | null
  /** The tenant it was started in; its steps run in that tenant. */
  readonly tenantId: string | null
  /**
   * An event the current step waits for (or fails on) that arrived while its `run` was still going;
   * the runner takes it when the run finishes. Usually `null`.
   */
  readonly received: {
    readonly step: number
    readonly failed: boolean
    readonly reason: string
    readonly payload: unknown
  } | null
  /** What happened so far, oldest first (the last 50 lines). */
  readonly log: readonly SagaLogEntry[]
  /** When it started. */
  readonly createdAt: Date
  /** When it last changed. */
  readonly updatedAt: Date
}

/**
 * Durable saga state, offered by a database plugin given a saga table (`sagaTable()` from
 * `@temenosjs/drizzle`). Without one, sagas are kept in memory (lost on restart).
 */
export interface SagaStore {
  /** Stores a new saga, as part of `tx` when given; resolves `false` (writing nothing) when the id exists. */
  insert(tx: unknown, record: SagaRecord): Promise<boolean>
  /** The saga with this id, or `undefined`. */
  get(id: string): Promise<SagaRecord | undefined>
  /**
   * Replaces the saga if its stored version is still `expected` (`record.version` is
   * `expected + 1`), as part of `tx` when given; resolves `false` and writes nothing otherwise.
   */
  update(tx: unknown, record: SagaRecord, expected: number): Promise<boolean>
  /** Sagas not finished whose `wakeAt` is at or before `now`, oldest first. */
  due(options: { now: Date; limit: number }): Promise<SagaRecord[]>
  /** Sagas, newest first, optionally of one name and of some statuses. */
  list(options: {
    name?: string
    status?: readonly SagaStatus[]
    limit: number
  }): Promise<SagaRecord[]>
}

/** What the app knows about a stored file; kept by a database provider with a files table. */
export interface FileRecord {
  readonly key: string
  readonly size: number
  readonly contentType: string
  readonly private: boolean
  /** Stored encrypted. */
  readonly pii: boolean
  /** What the file belongs to, such as `{ type: 'member', id: '42' }`. */
  readonly owner: { readonly type: string; readonly id: string } | null
}

/** The `files` metadata table of a database provider (`@temenosjs/drizzle`'s `filesTable()`). */
export interface FilesStore {
  /** Writes a *pending* row, outside any transaction of the caller. */
  record(file: FileRecord): Promise<void>
  /** Marks rows as kept (their transaction committed, or `storage.keep`). */
  confirm(keys: readonly string[]): Promise<void>
  remove(key: string): Promise<void>
  /** Keys of rows still pending that are older than `olderThan`: files nobody kept. */
  pending(options: { olderThan: Date; limit: number }): Promise<string[]>
}

/** What an audit entry is about. */
export interface AuditTarget {
  /** The kind of thing, such as `'loan'` or a table's name. */
  readonly type: string
  readonly id: string
}

/** One changed field: `from` is missing for something new, `to` for something removed. */
export interface AuditChange {
  readonly from?: unknown
  readonly to?: unknown
}

/** One line of the audit log (`audit.record`): who did what, to what, when and from where. */
export interface AuditEntry {
  /** A version 7 UUID, so ids sort by time. */
  readonly id: string
  /** What was done, such as `'loan.returned'`. */
  readonly action: string
  /** The user who did it, or `null` for a job, a script or a visitor who is not logged in. */
  readonly actorId: string | null
  /** The API key the user came in with (`@temenosjs/api-keys`), or `null`. */
  readonly apiKeyId: string | null
  readonly target: AuditTarget | null
  /** The changed fields by name, or `null` when the entry carries no record. */
  readonly changes: Readonly<Record<string, AuditChange>> | null
  readonly meta: Readonly<Record<string, unknown>> | null
  readonly requestId: string | null
  /** The client's address (`currentRequest().ip`), or `null` outside a request. */
  readonly ip: string | null
  readonly tenantId: string | null
  readonly createdAt: Date
}

/** Which entries an audit store reads; conditions that are present all apply. */
export interface AuditFilter {
  /** A tenant's entries, or with `null` those without a tenant. Left out: every tenant's. */
  readonly tenantId?: string | null
  readonly targetType?: string
  readonly targetId?: string
  readonly actorId?: string
  readonly action?: string
  readonly requestId?: string
  /** `createdAt` at or after. */
  readonly from?: Date
  /** `createdAt` at or before. */
  readonly to?: Date
  /** Only entries whose id sorts before this one (the next page). */
  readonly beforeId?: string
}

/**
 * The audit log's table, offered by a database plugin given one (`auditTable()` from
 * `@temenosjs/drizzle`, or the `audit` option of the Prisma, Kysely and MongoDB plugins). Every method works in `tx` (the open transaction's handle) when given.
 */
export interface AuditStore {
  /** Adds the entries, all or none. Never changes one that is there. */
  write(tx: unknown, entries: readonly AuditEntry[]): Promise<void>
  /** Up to `limit` entries that match, highest id (newest) first. */
  list(tx: unknown, filter: AuditFilter, limit: number): Promise<AuditEntry[]>
  /** Deletes entries created before `date`, of one tenant when `tenantId` is there; resolves how many. */
  deleteBefore(
    tx: unknown,
    date: Date,
    filter: { readonly tenantId?: string | null },
  ): Promise<number>
}

export interface DatabaseProvider {
  /** The client the app uses (for example a Drizzle instance, wrapped with `database()` or not). */
  readonly client: object
  /**
   * Opens a transaction on `client` and calls `fn` with its handle; when `outer` (an open
   * transaction handle) is given, opens a savepoint inside it instead. Commits when `fn` resolves,
   * rolls back (to the savepoint) when it throws, and returns or rethrows `fn`'s result.
   * `transaction()` puts the handle into the request context, so providers do not.
   */
  transaction<T>(fn: (tx: unknown) => Promise<T>, outer?: unknown): Promise<T>
  ping(): Promise<void>
  migrate?(): Promise<void>
  /**
   * Tells whether `error` (anything a query threw) is a constraint violation, so the app answers
   * `409 DUPLICATE`, `409 REFERENCE_ERROR` or `400` instead of a 500. Return `undefined` for any
   * other error. Must not throw.
   */
  classify?(error: unknown): DatabaseViolation | undefined
  /** The durable event outbox, when the database plugin was given a table for it. */
  readonly outbox?: OutboxStore
  /** The inbox of messages handled from a broker, when the database plugin was given a table for it. */
  readonly inbox?: InboxStore
  /** The files metadata table, when the database plugin was given one. */
  readonly files?: FilesStore
  /** Where sagas keep their state, when the database plugin was given a table for it (ADR-114). */
  readonly sagas?: SagaStore
  /** Where notifications are kept, when the database plugin was given their tables (ADR-159). */
  readonly notifications?: NotificationStore
  /** The audit log's table, when the database plugin was given one (ADR-158). */
  readonly audit?: AuditStore
  /**
   * Runs `work` only if no other instance holds the lock named `key`, and holds the lock until
   * `work` finishes (a Postgres advisory lock). Resolves `false` without running `work` when
   * another instance has it. Never waits for the lock.
   */
  tryLock?(key: string, work: () => Promise<void>): Promise<boolean>
  /**
   * The connection pool's figures now, for `/metrics` (ADR-132), when the driver tells them.
   * Called on every scrape, so it must not touch the database. Return `undefined` (or leave a
   * figure out) when the driver does not say.
   */
  pool?(): DatabasePool | undefined
  /**
   * Tells whether `error` means the database gave up waiting: a statement ran past its statement
   * timeout (`'statement'`), or no connection came free in time (`'connection'`). The app then
   * answers `503 DATABASE_TIMEOUT` instead of a 500 (ADR-132). `undefined` for anything else.
   * Must not throw.
   */
  timeout?(error: unknown): 'statement' | 'connection' | undefined
}

/** A connection pool's figures, as `DatabaseProvider.pool` reports them. */
export interface DatabasePool {
  /** The most connections the pool opens. */
  readonly max?: number
  /** Connections open now, busy or idle. */
  readonly open?: number
  /** Open connections nobody uses now. */
  readonly idle?: number
  /** Queries or transactions waiting for a connection to come free. */
  readonly waiting?: number
}

/** A constraint violation, as a database provider's `classify` reports it. */
export interface DatabaseViolation {
  readonly kind: 'unique' | 'foreign-key' | 'not-null' | 'check'
  /** The constraint's name, when the database gives one (not for not-null). */
  readonly constraint?: string
  /** The fields involved: API property names when the provider knows them, else column names. */
  readonly fields?: readonly string[]
  /** Foreign key only: `true` when a row that others still reference was deleted or changed. */
  readonly referenced?: boolean
}

/** What an auth provider knows about the current request (DESIGN §12). */
export interface AuthSession {
  readonly user: AuthUser
  /**
   * The provider's own session object, when it has one (Better Auth returns one). Temenos JS does not
   * read it — it is here so a provider can return its natural shape without casting.
   */
  readonly session?: unknown
  /**
   * The tenant this credential belongs to, such as the workspace of an API key. The request then
   * works for that tenant, and a request whose own tenant (`createApp({ tenant })`) is another one
   * is refused with `403 TENANT_MISMATCH` (ADR-131).
   */
  readonly tenant?: string | null
  /**
   * When this login ends, if the provider knows: a token's expiry, a session's or an API key's (a
   * `Date` or milliseconds). A WebSocket or `realtime.stream()` opened with the login is closed at
   * that time, so the client connects again with a fresh one.
   */
  readonly expiresAt?: Date | number | null
}

/**
 * How an app logs people in (DESIGN §12). An app may install several: they are asked in the order
 * they were added, and the first that knows the request answers (ADR-131).
 */
export interface AuthProvider {
  /** The session of this request, or `null` when nobody is logged in. */
  getSession(request: Request): Promise<AuthSession | null> | AuthSession | null
  /**
   * The roles of a user, when they do not live on the user object. Without this, `role` and
   * `access` read the user's own `role` or `roles` field.
   */
  roles?(user: AuthUser): readonly string[]
  /** `true` when the session lives in a cookie, which turns on the CSRF checks. */
  cookieBased?: boolean
  /**
   * `true` when this request carries this provider's own kind of credential (an API key with its
   * prefix). With several providers, the first one that claims a request answers alone, even with
   * `null`, so a bad key is refused rather than passed to the next provider. Providers without
   * `claims` are asked in order after that, until one finds a session.
   */
  claims?(request: Request): boolean
}

/** Values a span can carry: text, numbers and booleans. */
export type SpanAttributes = Record<string, string | number | boolean>

/** What kind of work a span covers. */
export type SpanKind = 'server' | 'client' | 'internal' | 'consumer'

export interface SpanOptions {
  /** Default `internal`. */
  kind?: SpanKind
  attributes?: SpanAttributes
  /**
   * The headers of a message this span handles (`traceparent`). When given, `span()` continues
   * the trace in them instead of the current one, so each message is a span of its sender's trace
   * and nothing leaks from one message to the next. Providers that ignore it start the span under
   * the current one.
   */
  headers?: Headers
}

/** One timed step of a trace. Core ends every span it starts, even when the work throws. */
export interface TraceSpan {
  setAttribute(key: string, value: string | number | boolean): void
  /** Records an exception on the span and marks it failed. */
  recordError(error: unknown): void
  /** Changes the name, for when the route is only known after the span started. */
  rename(name: string): void
  /** Ends the span. `failed: true` marks it as an error (a 5xx answer, for example). */
  end(options?: { failed?: boolean }): void
}

/**
 * Distributed tracing. Core starts a span for each request, outgoing `http` call, job run and
 * `transaction()` when a provider is installed, and passes the trace on to the services it calls
 * (`traceparent`). With no provider nothing is traced and nothing is paid for.
 */
export interface TracingProvider {
  /**
   * Starts the span of a request: a child of the trace in `headers` (`traceparent`) when there is
   * one, a new trace otherwise. It becomes the current span for the rest of the request.
   *
   * `headers` holds the request's headers only when the caller is another service of the system
   * (a valid service token). For any other caller it is empty, so a visitor cannot choose the
   * trace id or the sampling decision, and the request's headers are in `unverifiedHeaders`: read
   * those only when the app was told that everything in front of it is trusted.
   */
  startRequest(
    name: string,
    options: SpanOptions & { headers: Headers; unverifiedHeaders?: Headers },
  ): TraceSpan
  /**
   * Runs `fn` inside a new span that is the current one while it runs. The span ends when `fn`
   * finishes; a throw is recorded and rethrown.
   */
  span<T>(name: string, options: SpanOptions, fn: (span: TraceSpan) => T | Promise<T>): Promise<T>
  /** Adds the headers that continue the current trace in a service this app calls. */
  inject(headers: Headers): void
  /** The ids of the current span, for log lines; `undefined` outside a trace. */
  active(): { traceId: string; spanId: string } | undefined
}

/**
 * How a field of a search index is used. `text` is searched with typo tolerance; `keyword` is an
 * exact value (a genre, a status) you filter and count by; `number` filters by range and sorts;
 * `boolean` filters.
 */
export type IndexFieldType = 'text' | 'keyword' | 'number' | 'boolean'

/** A search index: its name and which fields are used for what. Make one with `defineIndex()`. */
export interface IndexDefinition {
  readonly name: string
  readonly fields: Readonly<Record<string, IndexFieldType>>
  /** Fields a query can sort by: every `number` field, plus the ones named in `defineIndex`. */
  readonly sortable: readonly string[]
}

/** What goes into an index: an `id` and the fields. Fields not declared in the index are stored and returned, not searched. */
export type SearchDocument = { id: string } & Record<string, unknown>

/** A value to filter by: equal to it, equal to any of a list, or within a range. */
export type FilterValue =
  | string
  | number
  | boolean
  | readonly (string | number)[]
  | { gt?: number; gte?: number; lt?: number; lte?: number }

/** A search, as the providers get it: every default already filled in and every field checked. */
export interface SearchRequest {
  /** The words to look for; empty means everything. */
  q: string
  filter: Record<string, FilterValue>
  sort?: { field: string; desc: boolean }
  /** 1-based. */
  page: number
  limit: number
  /** `keyword` fields to count the results by. */
  facets: string[]
}

export interface SearchResponse<T = SearchDocument> {
  hits: T[]
  /** How many documents match (all pages). */
  total: number
  /** For each requested facet, how many matches have each value. */
  facets: Record<string, Record<string, number>>
}

export interface SearchProvider {
  /** Creates the index (or brings an existing one in line with `index`). Safe to repeat. */
  ensureIndex(index: IndexDefinition): Promise<void>
  /** Adds or replaces documents by `id`. Resolves when they can be searched. */
  upsert(index: IndexDefinition, documents: SearchDocument[]): Promise<void>
  /** Removes documents by id; an id that is not there is fine. */
  remove(index: IndexDefinition, ids: string[]): Promise<void>
  query(index: IndexDefinition, request: SearchRequest): Promise<SearchResponse>
}

/** What a customer is asked to pay: one amount for one thing, on the provider's hosted page. */
export interface CheckoutRequest {
  /** In minor units (paise, cents): `50000` is 500.00 INR. A positive integer. */
  amount: number
  /** ISO 4217 code, upper case: `'INR'`, `'USD'`. */
  currency: string
  /** Your own id for what is being paid (a fine's id). Comes back on every payment event. 1 to 40 characters. */
  reference: string
  /** Shown to the customer on the payment page. */
  description?: string
  /** Filled in on the payment page. Paystack needs it. */
  customerEmail?: string
  /** With the country code: `'+919876543210'`. Cashfree needs it; Razorpay fills it in. */
  customerPhone?: string
  /** Where the customer lands after paying. */
  successUrl: string
  /** Where the customer lands when they leave without paying. Razorpay and Cashfree have no such page: ignored there. */
  cancelUrl: string
}

/** A started checkout: send the customer to `url`. `id` identifies it in `payments.get()` and `refund()`. */
export interface Checkout {
  id: string
  url: string
}

/** Where a checkout stands. `paid` is final; `pending` can still become any of the others. */
export type PaymentState = 'pending' | 'paid' | 'expired' | 'cancelled'

export interface Payment {
  /** The checkout id. */
  id: string
  reference: string
  state: PaymentState
  /** What was asked for, in minor units. */
  amount: number
  currency: string
}

export interface Refund {
  id: string
  /** `pending` refunds usually complete within days; `failed` ones need a look in the provider's dashboard. */
  state: 'pending' | 'succeeded' | 'failed'
  /** In minor units. */
  amount: number
  currency: string
}

/** How often a plan is charged. */
export type BillingPeriod = 'week' | 'month' | 'quarter' | 'year'

/** One entry of `definePlans()`. */
export interface PlanDefinition {
  /** Shown to the customer on the payment page and on invoices: `'Pro'`. */
  name: string
  /** What one period costs, per currency, in minor units: `{ INR: 99_900, USD: 1_200 }`. */
  price: Readonly<Record<string, number>>
  every: BillingPeriod
  /** Days before the first charge. The card is saved when the trial starts. Default: no trial. */
  trialDays?: number
}

/** A plan made by `definePlans()`. `id` is its key there, and `plan` in subscriptions and events. */
export interface Plan<Id extends string = string> extends Readonly<PlanDefinition> {
  readonly id: Id
}

/** A plan in one currency, as providers get it. */
export interface BillingPlan {
  id: string
  name: string
  amount: number
  currency: string
  every: BillingPeriod
}

/** What `subscriptions.start()` hands a provider, checked and with the defaults filled in. */
export interface SubscriptionRequest {
  plan: BillingPlan
  quantity: number
  /** `0` means the first period is charged at once. */
  trialDays: number
  reference: string
  customerEmail?: string
  customerId?: string
  successUrl: string
  cancelUrl: string
}

/**
 * Where a subscription stands.
 * - `pending`: the first payment has not gone through yet.
 * - `trialing`: in its trial; the card is saved and charged when the trial ends.
 * - `active`: paid up.
 * - `past_due`: the last charge failed and the provider is trying again.
 * - `unpaid`: every retry failed. The customer has to pay or change the card.
 * - `paused`: paused in the provider's dashboard.
 * - `ended`: cancelled, completed or never started. Final.
 */
export type SubscriptionState =
  | 'pending'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'unpaid'
  | 'paused'
  | 'ended'

/** A subscription as the provider has it now. Dates are ISO strings. */
export interface Subscription {
  id: string
  /** The plugin it lives in: `'stripe'`, `'razorpay'`, `'paddle'`. */
  provider: string
  /** Yours, from `subscriptions.start()`. Empty for a subscription made in the provider's dashboard. */
  reference: string
  /** The plan's key in `definePlans()`. Empty for a plan made in the provider's dashboard. */
  plan: string
  quantity: number
  state: SubscriptionState
  /** Whether the customer should have what they pay for: `trialing`, `active` or `past_due`. */
  access: boolean
  /** What one unit costs per period, in minor units. */
  amount: number
  currency: string
  /** When the current period (or the trial) ends and the next charge is due. */
  periodEnd: string | null
  trialEnd: string | null
  /** When it will end because it was cancelled; `null` while it renews. */
  cancelsAt: string | null
  /** The provider's id of the customer; pass it to `subscriptions.start()` when they subscribe again. */
  customerId: string | null
  /** When the provider was asked. Save it, and ignore an event that is older than what you saved. */
  checkedAt: string
}

/** The subscription half of a Payments provider. */
export interface SubscriptionsProvider {
  start(request: SubscriptionRequest): Promise<{ url: string }>
  /** `null` when the provider does not know the id. */
  get(id: string): Promise<Subscription | null>
  /** Changes the plan, the quantity or both, from now on. */
  change(id: string, change: { plan?: BillingPlan; quantity?: number }): Promise<Subscription>
  cancel(id: string, options: { now: boolean }): Promise<Subscription>
  /** Takes back a cancellation that has not happened yet. */
  uncancel(id: string): Promise<Subscription>
  /** A hosted page where the customer changes the saved card. */
  manage(id: string, options: { returnUrl: string }): Promise<{ url: string }>
}

export interface PaymentsProvider {
  checkout(request: CheckoutRequest): Promise<Checkout>
  /** `null` when the provider does not know the id. */
  get(id: string): Promise<Payment | null>
  /** Refunds a paid checkout, all of it or `amount` of it. Throws when it is not paid or already refunded. */
  refund(id: string, options: { amount?: number }): Promise<Refund>
  /** Plans charged again every period. Optional: `subscriptions.*` says so when a provider has none. */
  subscriptions?: SubscriptionsProvider
  /** Where its webhook is mounted, so two providers on one address are refused when the app starts. */
  webhookPath?: string
}

/** What a flag can be: on or off, or a string or number (a variant, a limit). */
export type FlagValue = boolean | string | number

/** Who is asking, so a rollout can treat people differently. Filled from the request when left out. */
export interface FlagContext {
  userId?: string
  tenantId?: string
  /** Anything else a provider's rules can use (plan, country). */
  attributes?: Record<string, string | number | boolean>
}

/** Evaluates flags for `flags.*` (`@temenosjs/posthog`, `@temenosjs/launchdarkly`, `envFlags`). */
export interface FlagsProvider {
  /**
   * The flag's value for this context, or `undefined` when the provider does not know the flag (the
   * declared default is used). `fallback` is that declared default: its type is the type of the
   * flag, for a service that stores values as text or wants to be told the default.
   */
  evaluate(
    name: string,
    context: FlagContext,
    fallback: FlagValue,
  ): Promise<FlagValue | undefined> | FlagValue | undefined
}

/** One message on a channel, as providers carry it. `data` is JSON. */
export interface RealtimeMessage {
  /** Unique per message and time-ordered (a UUIDv7); sent to the browser as the SSE `id`. */
  id: string
  /**
   * Where it is delivered: the channel name (`loan-updates`), or the channel in a room
   * (`room-message@north/42`). Providers route on it as an opaque string.
   */
  channel: string
  data: unknown
  /** Deliver only to streams of this user and/or tenant. Without it, to every stream of the channel. */
  to?: { userId?: string; tenantId?: string }
  /** The socket that sent it with `skipSender`: that socket does not receive it. */
  from?: string
}

/**
 * Who is connected to a room, kept by the Realtime provider so every instance sees the same list.
 * An entry lives `ttl` seconds unless added again (sockets refresh theirs), so a crashed instance's
 * entries go away by themselves.
 */
export interface RealtimePresence {
  /** Adds or refreshes one connection of a user; `true` when it is the user's first live one in the room. */
  add(room: string, userId: string, connection: string, ttl: number): Promise<boolean> | boolean
  /** Removes one connection; `true` when the user has no live connection left in the room. */
  remove(room: string, userId: string, connection: string): Promise<boolean> | boolean
  /** The ids of the users with a live connection in the room. */
  list(room: string): Promise<string[]> | string[]
}

/**
 * Carries `realtime.publish` messages to every instance's streams.
 *
 * @experimental The provider contract may change in a 1.x minor until a provider package ships
 * (API-REVIEW §8). `flags.*` and `realtime.*` in app code are stable.
 */
export interface RealtimeProvider {
  /** Delivers the message to every subscriber of its channel, on every instance. */
  publish(message: RealtimeMessage): Promise<void>
  /** Calls `handler` for each message published to `channel` until the returned function is called. */
  subscribe(
    channel: string,
    handler: (message: RealtimeMessage) => void,
  ): Promise<() => void | Promise<void>> | (() => void | Promise<void>)
  /**
   * The channel's latest messages, oldest first, so a browser that reconnects with `Last-Event-ID`
   * gets what it missed. Optional: without it nothing is replayed. Keep a short window (the
   * built-in providers keep the last 100 messages for 5 minutes).
   */
  recent?(channel: string): Promise<RealtimeMessage[]> | RealtimeMessage[]
  /** Who is in each room (WebSocket routes with `presence: true`). Optional: without it presence is refused. */
  presence?: RealtimePresence
}

/**
 * A message on a broker: the envelope of an event that crosses services (MICROSERVICES §4.1).
 * Brokers carry it unchanged; `payload` and `headers` are JSON-safe.
 *
 * @experimental The broker contract may change in a 1.x minor until the first microservices
 * release (MICROSERVICES §18 M7). `emit` and `on` in app code are stable.
 */
export interface BrokerMessage {
  /** Unique per message (a UUID). Brokers drop a second publish with the same id. */
  readonly id: string
  /** Where it is published: the event name and version, `loans.loan-created.v1`. */
  readonly topic: string
  /** The event name, `loans.loan-created`. */
  readonly type: string
  /** The event's version (`event(…, { version })`). */
  readonly version: number
  /** ISO time of the `emit`. */
  readonly occurredAt: string
  /** The service that emitted it. */
  readonly source: string
  /** The request id of the work that emitted it; the consumer's logs carry it too. */
  readonly requestId: string | null
  /** The id of the user the work was done for, or `null`. */
  readonly actor: string | null
  /** Trace context (`traceparent`) and other propagation headers. */
  readonly headers: Readonly<Record<string, string>>
  /** The event data. */
  readonly payload: unknown
  /**
   * Set on a message of an ordered event (`event(…, { ordered: true })`): the value of its key
   * field. An ordered subscription gets the messages of one key one at a time, in publish order.
   */
  readonly key?: string
}

/** One delivery of a message to a consumer group. */
export interface BrokerDelivery {
  /** The message as published. */
  readonly message: BrokerMessage
  /** 1 for the first delivery to this group, then 2, 3 … */
  readonly attempt: number
}

/**
 * What a consumer tells the broker after a delivery: done; deliver it again to this group after
 * `delayMs`; or move it to the dead-letter queue.
 */
export type BrokerOutcome =
  | { readonly type: 'ack' }
  | { readonly type: 'retry'; readonly delayMs: number }
  | { readonly type: 'dead'; readonly reason: string }

/** A message a consumer group gave up on. */
export interface DeadLetter {
  /** Names this dead letter in `deadLetters.retry` and `discard`. */
  readonly id: string
  readonly group: string
  readonly message: BrokerMessage
  readonly attempts: number
  readonly reason: string
  /** ISO time it was moved to the dead-letter queue. */
  readonly failedAt: string
}

/** An open subscription. */
export interface BrokerSubscription {
  /** Stops new deliveries and waits for the ones in progress. */
  close(): Promise<void>
}

/**
 * Carries events between services. Each consumer group (a service) gets every message of a topic
 * it subscribes to, at least once; the instances of a group share them, each message going to
 * one. The core decides retries and dead letters; the broker applies them. Every provider passes
 * `brokerContract` from `temenos/testing/contracts`.
 *
 * @experimental See `BrokerMessage`.
 */
export interface BrokerProvider {
  /**
   * Stores the message for every group subscribed to its topic, now or later (a group that has
   * subscribed once keeps receiving, even while none of its instances is connected). Resolves when
   * the broker has it. A second publish with the same `id` (within the broker's de-duplication
   * window) is dropped.
   */
  publish(message: BrokerMessage): Promise<void>
  /**
   * Delivers the messages of `topic` for `group` to `handler`, at most `prefetch` at a time per
   * subscription, and applies the outcome the handler returns. A handler that throws counts as
   * `{ type: 'retry' }` after a short delay.
   */
  subscribe(
    options: {
      topic: string
      group: string
      prefetch: number
      /**
       * Deliver messages that share a `key` one at a time, in the order they were published: the
       * next one waits until the one before is acked or dead, its retries included. Messages of
       * other keys are not held back.
       */
      ordered?: boolean
    },
    handler: (delivery: BrokerDelivery) => Promise<BrokerOutcome>,
  ): Promise<BrokerSubscription>
  /** Resolves when the broker answers; used by `/ready`. */
  ping(): Promise<void>
  /**
   * How far `group` is behind on `topic`: messages stored for it and not yet handled (dead letters
   * not counted), and when the oldest was published when the broker knows. Read by `/metrics`.
   */
  backlog?(options: { topic: string; group: string }): Promise<Backlog>
  /**
   * Hands every message of `topic` the broker still keeps (published at or after `since`, when
   * given) to `handler`, one at a time, oldest first, and resolves how many. Reads only: no group
   * receives anything. Used by `tmn replay` to rebuild a read model.
   */
  replay?(
    options: { topic: string; since?: Date },
    handler: (message: BrokerMessage) => Promise<void>,
  ): Promise<number>
  /** The dead-letter queue (`tmn dlq`). */
  readonly deadLetters: {
    /** Newest first. */
    list(options?: { group?: string; limit?: number }): Promise<DeadLetter[]>
    count(options?: { group?: string }): Promise<number>
    /** Delivers it again to its group only, as a first attempt, and removes it from the queue. */
    retry(id: string): Promise<boolean>
    /** Removes it. */
    discard(id: string): Promise<boolean>
  }
}

/** One turn of a conversation with a model. */
export interface AiMessage {
  role: 'user' | 'assistant'
  content: string
}

/** How hard a model thinks before it answers. Providers map it to their own setting. */
export type AiEffort = 'low' | 'medium' | 'high'

/** What `ai.generate()` and `ai.stream()` hand the provider: plain JSON, no TypeBox. */
export interface AiRequest {
  /** The model id. Always set: `ai.*` fills in the plugin's default. */
  model: string
  /** Instructions that frame the conversation (trusted text: never put user input here). */
  system?: string
  /** Oldest first; the last one is the user's. */
  messages: AiMessage[]
  /** The most tokens the answer may use. */
  maxTokens: number
  effort?: AiEffort
  /**
   * The answer must be JSON in this shape (a JSON Schema made from the TypeBox schema given to
   * `ai.generate`). Providers use their structured-output feature; temenos checks the answer again.
   */
  schema?: { name: string; schema: Record<string, unknown> }
  /** Aborted when the call's `timeout` passes or the caller gives up. */
  signal: AbortSignal
}

/** Why the model stopped: `end` (finished), `length` (hit `maxTokens`), `refusal` (declined) or `other`. */
export type AiStop = 'end' | 'length' | 'refusal' | 'other'

/** Tokens a call used, as the provider counted them. */
export interface AiUsage {
  inputTokens: number
  outputTokens: number
  /** Input tokens read from the provider's prompt cache (included in `inputTokens`), when it says. */
  cachedInputTokens?: number
}

/** A finished answer. */
export interface AiResponse {
  text: string
  /** The model that answered (a fallback may differ from the one asked for). */
  model: string
  stop: AiStop
  usage: AiUsage
}

/** What a streaming provider yields: pieces of text, then the finished answer once. */
export type AiStreamEvent = { type: 'text'; text: string } | { type: 'done'; response: AiResponse }

/**
 * A language model behind `ai.generate()` and `ai.stream()`.
 *
 * @experimental The provider contract may change in a 1.x minor while more providers ship
 * (ADR-119). `ai.*` in app code is stable.
 */
export interface AiProvider {
  /** Short and lower-case (`anthropic`, `openai`): the `provider` label on `/metrics`. */
  readonly name: string
  /** The model used when a call names none. */
  readonly defaultModel: string
  generate(request: AiRequest): Promise<AiResponse>
  /** Without it, `ai.stream()` yields the whole answer at once. */
  stream?(request: AiRequest): AsyncIterable<AiStreamEvent>
}

export const Mail = contract<MailProvider, 'Mail'>('Mail')
export const Sms = contract<SmsProvider, 'Sms'>('Sms')
export const Storage = contract<StorageProvider, 'Storage'>('Storage')
export const Cache = contract<CacheProvider, 'Cache'>('Cache')
export const Queue = contract<QueueProvider, 'Queue'>('Queue')
export const ErrorTracker = contract<ErrorTrackerProvider, 'ErrorTracker'>('ErrorTracker')
export const Database = contract<DatabaseProvider, 'Database'>('Database')
export const Auth = contract<AuthProvider, 'Auth'>('Auth')
export const Tracing = contract<TracingProvider, 'Tracing'>('Tracing')
export const Search = contract<SearchProvider, 'Search'>('Search')
export const Payments = contract<PaymentsProvider, 'Payments'>('Payments')
/** @experimental See `PushProvider`. */
export const Push = contract<PushProvider, 'Push'>('Push')
/** @experimental See `AiProvider`. */
export const Ai = contract<AiProvider, 'Ai'>('Ai')
/** The feature flag provider: see `FlagsProvider`. */
export const Flags = contract<FlagsProvider, 'Flags'>('Flags')
/** @experimental See `RealtimeProvider`. */
export const Realtime = contract<RealtimeProvider, 'Realtime'>('Realtime')
/** @experimental See `BrokerMessage`. */
export const Broker = contract<BrokerProvider, 'Broker'>('Broker')
