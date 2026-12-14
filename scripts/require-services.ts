/**
 * Test preload (bunfig.toml). Service-backed tests skip with a warning when their service is down,
 * which is right on a laptop and wrong in CI: there a missing service would look like a pass.
 * With REQUIRE_SERVICES=1 (set in CI) every service of docker-compose.yml must accept a connection
 * before any test runs, or the run fails and names the missing ones.
 */
import { readFileSync } from 'node:fs'

if (process.env.REQUIRE_SERVICES === '1') {
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8')
  // `  name:` at two spaces under `services:`, then its `ports: ["host:container"]`
  const services: { name: string; port: number }[] = []
  let current: string | undefined
  for (const line of compose.split('\n')) {
    const name = /^ {2}([a-z0-9-]+):\s*$/.exec(line)?.[1]
    if (name) current = name
    const port = /^ {4}ports:\s*\[\s*"(\d+):\d+"/.exec(line)?.[1]
    if (current && port) services.push({ name: current, port: Number(port) })
  }
  if (services.length === 0)
    throw new Error('REQUIRE_SERVICES: found no ports in docker-compose.yml')

  const answers = (port: number) =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 2000)
      Bun.connect({
        hostname: '127.0.0.1',
        port,
        socket: {
          open(socket) {
            clearTimeout(timer)
            socket.end()
            resolve(true)
          },
          data() {},
          error() {
            clearTimeout(timer)
            resolve(false)
          },
          connectError() {
            clearTimeout(timer)
            resolve(false)
          },
        },
      }).catch(() => {
        clearTimeout(timer)
        resolve(false)
      })
    })

  const results = await Promise.all(
    services.map(async (s) => ({ ...s, up: await answers(s.port) })),
  )
  const missing = results.filter((s) => !s.up)
  if (missing.length > 0) {
    const list = missing.map((s) => `${s.name} (port ${s.port})`).join(', ')
    console.error(`REQUIRE_SERVICES=1 but these services do not answer: ${list}`)
    console.error(
      'Start them with `docker compose up -d --wait`, or unset REQUIRE_SERVICES to let their tests skip.',
    )
    process.exit(1)
  }
}
