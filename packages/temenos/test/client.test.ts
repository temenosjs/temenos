import { afterEach, describe, expect, it } from 'bun:test'
import { createApp, defineChannel, realtime, routes, t } from '../src'
import { connectSocket, type SocketStatus } from '../src/client'

const boardMoves = defineChannel('board-move', t.Object({ square: t.Number() }))

const running: { stop(force?: boolean): unknown }[] = []
afterEach(async () => {
  for (const app of running.splice(0)) await app.stop(true)
})

/** A public game board: moves go to the room in the path; `kick` drops the socket from the server. */
function board() {
  const app = createApp({ logger: { level: 'silent' } })
    .use(
      routes('/games', { public: true })
        .ws('/:gameId', {
          body: t.Object({ type: t.String(), square: t.Optional(t.Number()) }),
          channels: [boardMoves],
          open: (ws) => realtime.join(ws.data.params.gameId),
          async message(ws, body) {
            if (body.type === 'kick') return void ws.close(4000, 'kicked')
            if (body.type === 'fail') throw new Error('boom')
            if (body.type === 'ping') return { pong: true }
            await realtime.publish(
              boardMoves,
              { square: body.square ?? 0 },
              { to: { room: ws.data.params.gameId } },
            )
          },
        })
        .post('/:gameId/move/:square', async ({ params }) => {
          await realtime.publish(
            boardMoves,
            { square: Number(params.square) },
            { to: { room: params.gameId } },
          )
          return { ok: true }
        }),
    )
    .listen(0)
  running.push(app)
  const port = app.server?.port as number
  return { url: `ws://localhost:${port}`, http: `http://localhost:${port}` }
}

async function until(test: () => boolean, ms = 2000) {
  for (let waited = 0; !test() && waited < ms; waited += 10) await Bun.sleep(10)
  return test()
}

describe('connectSocket (temenos/client)', () => {
  it('sends what was queued before it opened; hands frames to the listener of their event', async () => {
    const { url } = board()
    const socket = connectSocket<{ type: string; square?: number }>(`${url}/games/g1`)
    const moves: number[] = []
    const other: unknown[] = []
    socket.on(boardMoves, (move) => moves.push(move.square))
    socket.onMessage((frame) => other.push(frame))
    socket.send({ type: 'move', square: 4 })
    socket.send({ type: 'ping' })
    expect(await until(() => moves.length === 1 && other.length === 1)).toBe(true)
    expect(moves).toEqual([4])
    expect(other).toEqual([{ pong: true }])
    socket.close()
    expect(socket.status).toBe('closed')
  })

  it('error frames go to onError', async () => {
    const { url } = board()
    const socket = connectSocket(`${url}/games/g1`)
    const codes: string[] = []
    socket.onError((error) => codes.push(error.code))
    socket.send({ nope: true })
    socket.send({ type: 'fail' })
    expect(await until(() => codes.length === 2)).toBe(true)
    expect(codes).toEqual(['VALIDATION_FAILED', 'INTERNAL_SERVER_ERROR'])
    socket.close()
  })

  it('reconnects by itself and is sent what it missed meanwhile', async () => {
    const { url, http } = board()
    const statuses: SocketStatus[] = []
    const socket = connectSocket(`${url}/games/g2`, { reconnect: { min: 200, max: 200 } })
    socket.onStatus((status) => statuses.push(status))
    const moves: number[] = []
    socket.on<{ square: number }>('board-move', (move) => moves.push(move.square))
    await until(() => socket.status === 'open')
    await fetch(`${http}/games/g2/move/1`, { method: 'POST' })
    expect(await until(() => moves.length === 1)).toBe(true)
    socket.send({ type: 'kick' })
    expect(await until(() => socket.status === 'reconnecting')).toBe(true)
    // published while the socket is away
    await fetch(`${http}/games/g2/move/2`, { method: 'POST' })
    await fetch(`${http}/games/g2/move/3`, { method: 'POST' })
    expect(await until(() => moves.length === 3)).toBe(true)
    expect(moves).toEqual([1, 2, 3])
    expect(statuses).toEqual(['open', 'reconnecting', 'open'])
    socket.close()
  })

  it('onResync: the server could not replay everything it missed, so the app reloads', async () => {
    const { url } = board()
    const old = Bun.randomUUIDv7('hex', Date.now() - 10 * 60_000)
    const socket = connectSocket(`${url}/games/g4?lastEventId=${old}`)
    let resyncs = 0
    const other: unknown[] = []
    socket.onResync(() => resyncs++)
    socket.onMessage((frame) => other.push(frame))
    expect(await until(() => resyncs === 1)).toBe(true)
    socket.send({ type: 'ping' })
    expect(await until(() => other.length === 1)).toBe(true)
    // the resync frame is not handed to onMessage
    expect(other).toEqual([{ pong: true }])
    expect(resyncs).toBe(1)
    socket.close()
  })

  it('reconnect: false stays closed', async () => {
    const { url } = board()
    const socket = connectSocket(`${url}/games/g3`, { reconnect: false })
    await until(() => socket.status === 'open')
    socket.send({ type: 'kick' })
    expect(await until(() => socket.status === 'closed')).toBe(true)
  })
})
