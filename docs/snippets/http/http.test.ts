import { afterAll, beforeAll, expect, it } from 'bun:test'
import { CircuitOpenError, HttpError } from 'temenos'
import { charge, chargeFine } from './http'

// the guide's code calls pay.example.com: answer it from here
const original = globalThis.fetch
const calls: { url: string; key: string | null }[] = []
let status = 200
beforeAll(() => {
  globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
    calls.push({
      url: String(input),
      key: new Headers(init?.headers).get('idempotency-key'),
    })
    return status === 200 ? Response.json({ id: 'ch_1' }) : new Response('boom', { status })
  }) as typeof fetch
})
afterAll(() => {
  globalThis.fetch = original
})

it('the http guide behaves as written: base address, idempotency key, then the breaker opens', async () => {
  expect(await chargeFine('m1', 5, 'f1')).toEqual({ id: 'ch_1' })
  expect(calls[0]).toEqual({ url: 'https://pay.example.com/v1/charges', key: 'fine-f1' })

  status = 400 // a refusal is not an outage: it never opens the circuit
  for (let i = 0; i < 6; i++) await expect(charge('m1', 5, 'f2')).rejects.toBeInstanceOf(HttpError)

  status = 500 // five failures open it, then calls are refused without leaving the process
  for (let i = 0; i < 5; i++) await expect(charge('m1', 5, 'f3')).rejects.toBeInstanceOf(HttpError)
  const before = calls.length
  await expect(charge('m1', 5, 'f3')).rejects.toBeInstanceOf(CircuitOpenError)
  expect(calls.length).toBe(before)
})
