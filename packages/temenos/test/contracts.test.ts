import { afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryCache } from '../src'
import { memoryFlags } from '../src/flags'
import { LocalStorage } from '../src/storage/local'
import {
  cacheContract,
  flagsContract,
  mailContract,
  queueContract,
  smsContract,
  storageContract,
} from '../src/testing/contracts'
import { fakeCache, fakeMail, fakeQueue, fakeSms, fakeStorage } from '../src/testing/fakes'

// the framework's own providers and the test fakes must behave like any provider
cacheContract('memoryCache()', () => ({ provider: memoryCache() }))
cacheContract('fake', () => ({ provider: fakeCache() }))
mailContract('fake', () => ({ provider: fakeMail() }))
smsContract('fake', () => ({ provider: fakeSms() }))
storageContract('fake', () => ({ provider: fakeStorage() }))
flagsContract('memoryFlags()', () => ({
  provider: memoryFlags({
    'contract-on': true,
    'contract-off': false,
    'contract-limit': 9,
    'contract.theme': 'dark',
    'contract-member': (c) => c.userId === 'ada',
    'contract-tenant': (c) => c.tenantId === 'north',
    'contract-plan': (c) => c.attributes?.plan === 'pro',
  }),
}))

const dir = mkdtempSync(join(tmpdir(), 'temenos-contract-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
storageContract('local disk', () => ({ provider: new LocalStorage(dir, () => 'contract-secret') }))

queueContract('fake', () => {
  const queue = fakeQueue()
  return {
    provider: queue,
    // the fake runs jobs when asked, once, and never waits or retries
    drain: (job) => queue.run(job).catch(() => {}),
    features: { delay: false, retry: false },
  }
})
