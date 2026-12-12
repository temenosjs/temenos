import { createInterface } from 'node:readline'

/** One choice of a `select` question. */
export interface Choice<T extends string = string> {
  value: T
  /** What the person sees next to the number. Default: the value. */
  label?: string
}

/** Questions for a person at a terminal. Only used when `ctx.interactive` is true. */
export interface Prompter {
  /** Pick one: type its number, or its name; Enter takes the default. */
  select<T extends string>(question: string, choices: readonly Choice<T>[], fallback: T): Promise<T>
  /** Yes or no; Enter takes the default. */
  confirm(question: string, fallback: boolean): Promise<boolean>
  /** Stops reading the input. */
  close(): void
}

/**
 * Prompts on line input: no dependency, no arrow keys. Questions are written to `write` (stderr, so
 * stdout stays free for the command's own output). When the input ends, every answer is its default.
 */
export function createPrompter(
  input: NodeJS.ReadableStream,
  write: (text: string) => void,
): Prompter {
  const lines: string[] = []
  const waiting: ((line: string | undefined) => void)[] = []
  let ended = false
  const rl = createInterface({ input, terminal: false })
  rl.on('line', (line) => {
    const next = waiting.shift()
    if (next) next(line)
    else lines.push(line)
  })
  rl.on('close', () => {
    ended = true
    for (const next of waiting.splice(0)) next(undefined)
  })

  const readLine = (): Promise<string | undefined> => {
    const line = lines.shift()
    if (line !== undefined) return Promise.resolve(line)
    if (ended) return Promise.resolve(undefined)
    return new Promise((resolve) => waiting.push(resolve))
  }

  return {
    async select<T extends string>(question: string, choices: readonly Choice<T>[], fallback: T) {
      const lines = choices.map(
        (c, i) => `  ${i + 1}) ${c.label ?? c.value}${c.value === fallback ? ' (default)' : ''}`,
      )
      for (;;) {
        write(`${question}\n${lines.join('\n')}\n> `)
        const answer = (await readLine())?.trim()
        if (answer === undefined || answer === '') return fallback
        const byNumber = choices[Number(answer) - 1]
        if (byNumber && /^\d+$/.test(answer)) return byNumber.value
        const byName = choices.find((c) => c.value === answer.toLowerCase())
        if (byName) return byName.value
        write(`'${answer}' is not one of the choices.\n`)
      }
    },
    async confirm(question: string, fallback: boolean) {
      for (;;) {
        write(`${question} ${fallback ? '[Y/n]' : '[y/N]'} `)
        const answer = (await readLine())?.trim().toLowerCase()
        if (answer === undefined || answer === '') return fallback
        if (['y', 'yes'].includes(answer)) return true
        if (['n', 'no'].includes(answer)) return false
        write("Please answer 'y' or 'n'.\n")
      }
    },
    close() {
      rl.close()
    },
  }
}
