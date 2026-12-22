import { readJobTenant } from '../jobs/engine'
import type {
  CacheProvider,
  JobRun,
  MailMessage,
  MailProvider,
  PushDevice,
  PushMessage,
  PushProvider,
  QueueProvider,
  SmsProvider,
  StorageProvider,
} from '../plugins/contracts'

type SmsMessage = Parameters<SmsProvider['send']>[0]

/** In-memory mail: nothing is sent, every message is kept in `sent`. */
export interface FakeMail extends MailProvider {
  readonly sent: MailMessage[]
  clear(): void
}

/** In-memory SMS: nothing is sent, every message is kept in `sent`. */
export interface FakeSms extends SmsProvider {
  readonly sent: SmsMessage[]
  clear(): void
}

/** In-memory push: nothing is sent, every message is kept in `sent` with the device it was for. */
export interface FakePush extends PushProvider {
  readonly sent: { device: PushDevice; message: PushMessage }[]
  clear(): void
}

/** In-memory file storage. `files` maps key to the stored blob. */
export interface FakeStorage extends StorageProvider {
  readonly files: Map<string, Blob>
  clear(): void
}

/** In-memory cache with ttl in seconds. */
export interface FakeCache extends CacheProvider {
  clear(): void
}

/** A job's name, or what `job()` returned. */
export type JobRef = string | { jobName: string } | { name: string }

/** A job that was added to the fake queue. */
export interface QueuedJob {
  readonly job: string
  readonly payload: unknown
  readonly options: Parameters<QueueProvider['add']>[2]
  /** The tenant the job was added in; it runs in that tenant (ADR-130). */
  readonly tenantId?: string
}

/** In-memory queue. Jobs are recorded, never run, so a test decides when work happens. */
export interface FakeQueue extends Omit<QueueProvider, 'schedule'> {
  /** The fake records schedules (see `cron`), so unlike the contract it always has `schedule`. */
  schedule(...args: Parameters<NonNullable<QueueProvider['schedule']>>): Promise<void>
  /** Jobs added under this name (or object with a `name`), oldest first. */
  scheduled(job: JobRef): QueuedJob[]
  readonly all: QueuedJob[]
  readonly cron: { job: string; cron: string; timezone?: string }[]
  /**
   * Runs the handler registered for `job` with each recorded payload, then forgets them. Pass
   * `{ attempt }` to run them as that try: the job's last try (`retry.attempts`, 3 by default) runs
   * its `onFailure` when the handler throws.
   */
  run(job: JobRef, options?: { attempt?: number }): Promise<void>
  clear(): void
}

export function fakeMail(): FakeMail {
  const sent: MailMessage[] = []
  return {
    sent,
    async send(message) {
      sent.push(message)
      return { id: `mail-${sent.length}` }
    },
    clear: () => void sent.splice(0),
  }
}

export function fakeSms(): FakeSms {
  const sent: SmsMessage[] = []
  return {
    sent,
    async send(message) {
      sent.push(message)
      return { id: `sms-${sent.length}` }
    },
    clear: () => void sent.splice(0),
  }
}

export function fakePush(): FakePush {
  const sent: FakePush['sent'] = []
  return {
    sent,
    publicKey: 'test-public-key',
    async send(device, message) {
      sent.push({ device, message })
      return { id: `push-${sent.length}` }
    },
    clear: () => void sent.splice(0),
  }
}

export function fakeStorage(): FakeStorage {
  const files = new Map<string, Blob>()
  let counter = 0
  return {
    files,
    async put(file, options) {
      const key = options?.key ?? `${options?.folder ? `${options.folder}/` : ''}file-${++counter}`
      files.set(
        key,
        file instanceof Blob
          ? file
          : new Blob(
              [file as unknown as ArrayBuffer],
              options?.contentType ? { type: options.contentType } : {},
            ),
      )
      return { key }
    },
    async get(key) {
      return files.get(key) ?? null
    },
    async delete(key) {
      files.delete(key)
    },
    async signedUrl(key, options) {
      return `https://storage.test/${key}?expires=${options?.expiresIn ?? 3600}`
    },
    async presignUpload(key) {
      return { url: `https://storage.test/upload/${key}` }
    },
    clear: () => files.clear(),
  }
}

export function fakeCache(): FakeCache {
  const entries = new Map<string, { value: unknown; expires: number | null }>()
  return {
    async get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.expires !== null && entry.expires <= Date.now()) {
        entries.delete(key)
        return undefined
      }
      return entry.value
    },
    async set(key, value, options) {
      entries.set(key, {
        value,
        expires: options?.ttl === undefined ? null : Date.now() + options.ttl * 1000,
      })
    },
    async delete(key) {
      entries.delete(key)
    },
    async increment(key, { ttl }) {
      const entry = entries.get(key)
      if (entry && typeof entry.value === 'number' && (entry.expires ?? Infinity) > Date.now()) {
        entry.value += 1
        return entry.value
      }
      entries.set(key, { value: 1, expires: Date.now() + ttl * 1000 })
      return 1
    },
    async incrementBy(key, amount, { ttl }) {
      const entry = entries.get(key)
      if (entry && typeof entry.value === 'number' && (entry.expires ?? Infinity) > Date.now()) {
        entry.value += amount
        return entry.value
      }
      entries.set(key, { value: amount, expires: Date.now() + ttl * 1000 })
      return amount
    },
    async count(key) {
      const entry = entries.get(key)
      return entry && typeof entry.value === 'number' && (entry.expires ?? Infinity) > Date.now()
        ? entry.value
        : 0
    },
    clear: () => entries.clear(),
  }
}

export function fakeQueue(): FakeQueue {
  const all: QueuedJob[] = []
  const storedOf = new WeakMap<QueuedJob, unknown>()
  const handlers = new Map<string, (payload: unknown, run?: JobRun) => Promise<void> | void>()
  const cron: FakeQueue['cron'] = []
  const nameOf = (job: JobRef) =>
    typeof job === 'string' ? job : 'jobName' in job ? job.jobName : job.name
  return {
    all,
    cron,
    async add(job, stored, options) {
      // a test reads the payload it gave, and the tenant beside it
      const { payload, tenantId } = readJobTenant(stored)
      const entry: QueuedJob = { job, payload, options, ...(tenantId ? { tenantId } : {}) }
      storedOf.set(entry, stored)
      all.push(entry)
    },
    async process(job, handler) {
      handlers.set(job, handler)
    },
    async schedule(job, expression, options) {
      cron.push({
        job,
        cron: expression,
        ...(options?.timezone ? { timezone: options.timezone } : {}),
      })
    },
    async cancel(key) {
      for (let i = all.length - 1; i >= 0; i--) if (all[i]?.options?.key === key) all.splice(i, 1)
    },
    scheduled: (job) => all.filter((entry) => entry.job === nameOf(job)),
    async run(job, options) {
      const run = options?.attempt === undefined ? undefined : { attempt: options.attempt }
      const name = nameOf(job)
      const handler = handlers.get(name)
      if (!handler) throw new Error(`No handler is registered for job '${name}'.`)
      const due = all.filter((entry) => entry.job === name)
      // a cron has no recorded jobs: run it once, as its schedule would
      if (due.length === 0 && cron.some((c) => c.job === name))
        return void (await handler(undefined, run))
      for (const entry of due) {
        all.splice(all.indexOf(entry), 1)
        await handler(storedOf.get(entry) ?? entry.payload, run)
      }
    },
    clear() {
      all.splice(0)
      cron.splice(0)
    },
  }
}
