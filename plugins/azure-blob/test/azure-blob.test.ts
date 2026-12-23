import { beforeAll, describe, expect, it } from 'bun:test'
import { Storage } from 'temenos'
import { startProvider, storageContract } from 'temenos/testing/contracts'
import { AzureBlobError, azureBlob } from '../src'
import { API_VERSION, sasUrl, sharedKey } from '../src/sign'

// These talk to Azurite, Microsoft's storage emulator (`docker compose up -d azurite`): it checks Shared
// Key signatures and SAS links, so a wrong signature fails here.
const ENDPOINT = process.env.TEST_AZURITE_ENDPOINT ?? 'http://127.0.0.1:10009/devstoreaccount1'
const ACCOUNT = 'devstoreaccount1'
// the emulator's well-known development key (public, from the Azurite documentation)
const KEY =
  'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw=='
const CONTAINER = 'temenos-test'
const reachable = await fetch(`${ENDPOINT}?comp=list`).then(
  () => true,
  () => false,
)
if (!reachable) console.warn('Azure Blob tests skipped: run `docker compose up -d azurite`')

process.env.AZURE_STORAGE_ACCOUNT = ACCOUNT
process.env.AZURE_STORAGE_KEY = KEY

const OTHER_CONTAINER = 'temenos-test-other'

beforeAll(async () => {
  if (!reachable) return
  await createContainer(CONTAINER)
  await createContainer(OTHER_CONTAINER)
})

async function createContainer(name: string) {
  // create the container with our own signature code (409 when it already exists)
  const url = new URL(`${ENDPOINT}/${name}?restype=container`)
  const headers: Record<string, string> = {
    'x-ms-date': new Date().toUTCString(),
    'x-ms-version': API_VERSION,
  }
  headers.authorization = sharedKey(
    { name: ACCOUNT, key: KEY },
    { method: 'PUT', url, headers, contentLength: 0 },
  )
  const response = await fetch(url, { method: 'PUT', headers })
  if (!response.ok && response.status !== 409) throw new Error(`container: ${response.status}`)
}

const open = (options: { container?: string } = {}) =>
  startProvider(
    azureBlob({ container: options.container ?? CONTAINER, endpoint: ENDPOINT }),
    Storage,
  )
const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

describe.skipIf(!reachable)('@temenosjs/azure-blob', () => {
  it('keeps the content type; names with slashes and odd characters round trip', async () => {
    const { provider, stop } = await open()
    const key = "covers/Dune & (1965) it's #1.png"
    await provider.put(BYTES, { key, contentType: 'image/png' })
    const blob = await provider.get(key)
    expect(blob?.type).toContain('image/png')
    expect([...new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0))]).toEqual([
      ...BYTES,
    ])
    await provider.delete(key)
    expect(await provider.get(key)).toBeNull()
    await stop()
  })

  it('a key with a parent-folder part is refused, and a blob of another container stays as it was', async () => {
    const other = await open({ container: OTHER_CONTAINER })
    const { key } = await other.provider.put(BYTES, { folder: 'ledgers' })
    const { provider, stop } = await open()
    for (const name of [`covers/../../${OTHER_CONTAINER}/${key}`, `../${OTHER_CONTAINER}/${key}`]) {
      await expect(provider.get(name)).rejects.toMatchObject({ status: 400 })
      await expect(provider.delete(name)).rejects.toMatchObject({ status: 400 })
      await expect(provider.put(BYTES, { key: name })).rejects.toMatchObject({ status: 400 })
    }
    expect((await other.provider.get(key))?.size).toBe(BYTES.length)
    await other.provider.delete(key)
    await stop()
    await other.stop()
  })

  it('stores an empty file', async () => {
    const { provider, stop } = await open()
    const { key } = await provider.put(new Uint8Array(), { contentType: 'text/plain' })
    expect((await provider.get(key))?.size).toBe(0)
    await provider.delete(key)
    await stop()
  })

  it('a wrong key is a 403 with the error code of the server, and not retryable', async () => {
    const saved = process.env.AZURE_STORAGE_KEY
    process.env.AZURE_STORAGE_KEY = Buffer.from('not the real key at all').toString('base64')
    try {
      const { provider, stop } = await open()
      const error = (await provider.put(BYTES).catch((e: unknown) => e)) as AzureBlobError
      expect(error).toBeInstanceOf(AzureBlobError)
      expect(error).toMatchObject({ status: 403, retryable: false })
      expect(error.code).toMatch(/^Authentication|^Authorization/) // the emulator and Azure word it differently
      expect(error.message).not.toContain(KEY)
      await stop()
    } finally {
      process.env.AZURE_STORAGE_KEY = saved
    }
  })

  it('a container that does not exist: a read finds nothing, a write says why', async () => {
    const { provider, stop } = await open({ container: 'no-such-container' })
    expect(await provider.get('a')).toBeNull()
    const error = (await provider.put(BYTES).catch((e: unknown) => e)) as AzureBlobError
    expect(error).toMatchObject({ status: 404, code: 'ContainerNotFound' })
    await stop()
  })
})

describe.skipIf(!reachable)('shared access signatures, checked by the emulator', () => {
  it('a download link works without credentials, and a changed signature does not', async () => {
    const { provider, stop } = await open()
    const { key } = await provider.put(BYTES, { folder: 'sas', contentType: 'image/png' })
    const link = await provider.signedUrl(key, { expiresIn: 60 })
    const response = await fetch(link)
    expect(response.status).toBe(200)
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...BYTES])
    // a different first character: a fixed one would leave a signature that already starts with it intact
    const tampered = link.replace(/sig=(.)/, (_, c) => `sig=${c === 'A' ? 'B' : 'A'}`)
    expect((await fetch(tampered)).status).toBe(403)
    // a read link cannot write
    expect(
      (await fetch(link, { method: 'PUT', headers: { 'x-ms-blob-type': 'BlockBlob' }, body: 'x' }))
        .status,
    ).toBe(403)
    await provider.delete(key)
    await stop()
  })

  it('an upload link takes a PUT with the blob type header, and cannot read', async () => {
    const { provider, stop } = await open()
    const key = `direct/${crypto.randomUUID()}.png`
    const link = (await provider.presignUpload?.(key, { expiresIn: 60 }))?.url ?? ''
    const put = await fetch(link, {
      method: 'PUT',
      headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': 'image/png' },
      body: BYTES,
    })
    expect(put.status).toBe(201)
    expect((await fetch(link)).status).toBe(403)
    expect([
      ...new Uint8Array((await (await provider.get(key))?.arrayBuffer()) ?? new ArrayBuffer(0)),
    ]).toEqual([...BYTES])
    await provider.delete(key)
    await stop()
  })

  it('a link past its expiry is refused', async () => {
    const { provider, stop } = await open()
    const { key } = await provider.put(BYTES, { contentType: 'image/png' })
    const old = sasUrl(
      { name: ACCOUNT, key: KEY },
      {
        url: new URL(`${ENDPOINT}/${CONTAINER}/${key}`),
        container: CONTAINER,
        name: key,
        permissions: 'r',
        expiresIn: 60,
        now: new Date(Date.now() - 3_600_000),
      },
    )
    expect((await fetch(old)).status).toBe(403)
    await provider.delete(key)
    await stop()
  })
})

if (reachable) {
  storageContract('@temenosjs/azure-blob', async () => {
    const { provider, stop } = await open()
    return { provider, stop }
  })
}
