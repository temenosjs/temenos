import { expect, it } from 'bun:test'
import { serversOf } from '../src/servers'

it('takes the user and password out of the address, for the client to send', () => {
  expect(serversOf('nats://loans:p%40ss@nats:4222, nats://loans:p%40ss@nats-2:4222')).toEqual({
    servers: ['nats://nats:4222', 'nats://nats-2:4222'],
    credentials: { user: 'loans', pass: 'p@ss' },
  })
  expect(serversOf('nats://localhost:4222')).toEqual({
    servers: ['nats://localhost:4222'],
    credentials: {},
  })
  expect(serversOf('token-only@nats:4222').credentials).toEqual({ user: 'token-only' })
})
