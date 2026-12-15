import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'

const MAIN = join(import.meta.dir, 'fixtures/buffered-logs/main.ts')

/** Runs the fixture with production buffering and reads its standard output through a pipe. */
async function run(how: string, count = 1000, readAfterMs = 0) {
  // a reader that starts late, through a shell pipe (Bun's own pipe to a child reads ahead at once)
  const command = readAfterMs
    ? ['sh', '-c', `"${process.execPath}" "${MAIN}" | (sleep ${readAfterMs / 1000}; cat)`]
    : [process.execPath, MAIN]
  const child = Bun.spawn(command, {
    env: { ...process.env, NODE_ENV: 'production', HOW: how, COUNT: String(count) },
    stdout: 'pipe',
    stderr: 'ignore',
  })
  const text = await new Response(child.stdout).text()
  await child.exited
  return text.split('\n').filter(Boolean)
}

const indexes = (lines: string[]) => lines.map((l) => (JSON.parse(l) as { i: number }).i)
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i)

describe('buffered log writes (production standard output)', () => {
  it('writes every line, whole and in order, when the process ends on its own', async () => {
    const lines = await run('end')
    expect(indexes(lines)).toEqual(upTo(1000))
  })

  // 1000 lines are past the 64 KB flush mark, so part goes out before the end and part at exit
  it('writes what is still buffered when the code calls process.exit()', async () => {
    expect(indexes(await run('exit'))).toEqual(upTo(1000))
  })

  it('writes what is still buffered when the process dies of an uncaught exception', async () => {
    expect(indexes(await run('throw'))).toEqual(upTo(1000))
  })

  // the old one-write-per-line logger kept only about half of these: the runtime drops at exit
  // whatever the pipe has not taken
  it('loses nothing at exit while the reader is slow and the pipe is full', async () => {
    expect(indexes(await run('exit', 20000, 300))).toEqual(upTo(20000))
    expect(indexes(await run('throw', 20000, 300))).toEqual(upTo(20000))
  })

  it('an error line goes out at once, with everything before it', async () => {
    const child = Bun.spawn([process.execPath, MAIN], {
      env: { ...process.env, NODE_ENV: 'production', HOW: 'error-then-hang', COUNT: '10' },
      stdout: 'pipe',
      stderr: 'ignore',
    })
    const reader = child.stdout.getReader()
    let text = ''
    const deadline = Date.now() + 5000
    while (!text.includes('"fatal"') && Date.now() < deadline) {
      const { value, done } = await reader.read()
      if (done) break
      text += new TextDecoder().decode(value)
    }
    child.kill()
    const lines = text.split('\n').filter(Boolean)
    expect(indexes(lines)).toEqual(upTo(11))
  })
})
