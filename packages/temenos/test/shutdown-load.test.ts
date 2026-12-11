import { describe, expect, it } from 'bun:test'

// SIGTERM while many clients keep sending requests to a real server process.
// Rules: a request the server began is always finished and answered 200; a request it never began
// fails at the connection (so a client can retry it); the process exits 0 once everything is done.
describe('graceful shutdown under load', () => {
  it('finishes every accepted request, refuses the rest cleanly and exits 0', async () => {
    const child = Bun.spawn(['bun', 'test/fixtures/shutdown-load/main.ts'], {
      cwd: `${import.meta.dir}/..`,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const lines: string[] = []
    const reader = (async () => {
      const decoder = new TextDecoder()
      let rest = ''
      for await (const chunk of child.stdout) {
        const parts = (rest + decoder.decode(chunk)).split('\n')
        rest = parts.pop() ?? ''
        lines.push(...parts.filter(Boolean))
      }
    })()
    for (let i = 0; i < 100 && !lines.some((l) => l.startsWith('ledger:start')); i++)
      await Bun.sleep(50)
    const port = lines.find((l) => l.startsWith('listening:'))?.split(':')[1]
    expect(port).toBeDefined()

    const answers = new Map<string, number | 'failed'>()
    let counter = 0
    let stop = false
    const client = async () => {
      while (!stop) {
        const id = `r${counter++}`
        answers.set(id, 'failed')
        try {
          const res = await fetch(`http://localhost:${port}/loans`, {
            method: 'POST',
            headers: { 'x-test-id': id, 'content-type': 'application/json' },
            body: '{}',
          })
          answers.set(id, res.status)
          if (res.status === 201) await res.json()
        } catch {
          answers.set(id, 'failed')
          await Bun.sleep(5)
        }
      }
    }
    const clients = Array.from({ length: 60 }, client)
    await Bun.sleep(600)
    const beforeSignal = lines.filter((l) => l.startsWith('began:')).length
    expect(beforeSignal).toBeGreaterThan(100)
    child.kill('SIGTERM')
    const exited = await child.exited
    stop = true
    await Promise.all(clients)
    await reader

    expect(exited).toBe(0)
    const began = new Set(lines.filter((l) => l.startsWith('began:')).map((l) => l.slice(6)))
    const ended = new Set(lines.filter((l) => l.startsWith('ended:')).map((l) => l.slice(6)))
    // everything the server began, it finished, and the client saw the answer
    expect(ended).toEqual(began)
    for (const id of began) expect(answers.get(id)).toBe(201)
    // nothing was answered with an error: a request is either served or refused at the connection
    for (const [id, answer] of answers) {
      if (!began.has(id)) expect(answer).toBe('failed')
    }
    // plugins stopped only after the last request finished, then the app hooks ran
    expect(lines).toContain('ledger:stop open=0')
    expect(lines.at(-1)).toBe('app:stop')
    const lastEnded = lines.findLastIndex((l) => l.startsWith('ended:'))
    expect(lines.indexOf('ledger:stop open=0')).toBeGreaterThan(lastEnded)
  }, 20_000)
})
