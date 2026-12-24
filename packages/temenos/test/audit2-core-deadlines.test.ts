// Deadlines that share one timer (ADR-199) are independent: when the callback of one throws, the
// others still fire on time.
import { describe, expect, it } from 'bun:test'
import { sharedDeadlines, type Waiting } from '../src/elysia/shared-deadlines'

describe('shared deadlines', () => {
  it('a callback that throws does not keep the deadlines behind it from firing', async () => {
    const errors: unknown[] = []
    const deadlines = sharedDeadlines((error) => errors.push(error))
    const fired: string[] = []
    const waiting = (name: string, broken = false): Waiting => ({
      start: Date.now(),
      ms: 40,
      fire: () => {
        if (broken) throw new Error(`the callback of ${name} failed`)
        fired.push(name)
      },
    })
    deadlines.join(waiting('A'))
    deadlines.join(waiting('B', true))
    deadlines.join(waiting('C'))
    deadlines.join(waiting('D', true))
    deadlines.join(waiting('E'))
    await Bun.sleep(150)
    expect(fired).toEqual(['A', 'C', 'E'])
    expect(errors.map((error) => (error as Error).message)).toEqual([
      'the callback of B failed',
      'the callback of D failed',
    ])
    // and the timer still watches what joins later
    deadlines.join(waiting('F'))
    await Bun.sleep(120)
    expect(fired).toEqual(['A', 'C', 'E', 'F'])
  })
})
