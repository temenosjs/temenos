import { createServer, type Server, type Socket } from 'node:net'

/** One mail the fake server accepted. */
export interface Received {
  from: string
  to: string[]
  data: string
  user: string | undefined
}

/**
 * A minimal SMTP server for tests: speaks just enough of the protocol (EHLO, AUTH PLAIN, MAIL, RCPT,
 * DATA, QUIT) to accept mail, and can be told to answer the next RCPT with an error code.
 */
export async function fakeSmtp() {
  const received: Received[] = []
  let failWith: string | undefined
  const sockets = new Set<Socket>()

  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let from = ''
    let to: string[] = []
    let user: string | undefined
    let data: string[] | undefined
    let buffer = ''
    const reply = (line: string) => socket.write(`${line}\r\n`)
    reply('220 localhost fake smtp')
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      for (;;) {
        if (data) {
          const end = buffer.indexOf('\r\n.\r\n')
          if (end === -1) return
          data.push(buffer.slice(0, end))
          buffer = buffer.slice(end + 5)
          received.push({ from, to, data: data.join(''), user })
          data = undefined
          to = []
          reply(`250 2.0.0 queued as q${received.length}`)
          continue
        }
        const eol = buffer.indexOf('\r\n')
        if (eol === -1) return
        const line = buffer.slice(0, eol)
        buffer = buffer.slice(eol + 2)
        const [verb = ''] = line.split(' ')
        switch (verb.toUpperCase()) {
          case 'EHLO':
            socket.write('250-localhost\r\n250 AUTH PLAIN\r\n')
            break
          case 'AUTH': {
            const decoded = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString('utf8')
            user = decoded.split('\0')[1]
            reply('235 2.7.0 ok')
            break
          }
          case 'MAIL':
            from = line.match(/<(.*)>/)?.[1] ?? ''
            reply('250 ok')
            break
          case 'RCPT':
            if (failWith) {
              reply(`${failWith} refused`)
              failWith = undefined
            } else {
              to.push(line.match(/<(.*)>/)?.[1] ?? '')
              reply('250 ok')
            }
            break
          case 'DATA':
            data = []
            reply('354 go ahead')
            break
          case 'QUIT':
            reply('221 bye')
            socket.end()
            break
          default:
            reply('250 ok')
        }
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    port,
    received,
    /** The next RCPT is refused with this reply code (`'550'` is permanent, `'450'` is temporary). */
    failNext(code: string) {
      failWith = code
    },
    async stop() {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
