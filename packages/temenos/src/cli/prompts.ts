import { createInterface, emitKeypressEvents } from 'node:readline'
import type { ReadStream } from 'node:tty'
import { CliError } from './errors'
import { err } from './ui'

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
 * Prompts with no dependency. Questions are written to `write` (stderr, so stdout stays free for the
 * command's own output). With `keys` and a terminal for input, a choice is picked with the arrow keys
 * (or its number) and Enter; otherwise answers are read as lines, and when the input ends every answer
 * is its default.
 */
export function createPrompter(
  input: NodeJS.ReadableStream,
  write: (text: string) => void,
  options: { keys?: boolean } = {},
): Prompter {
  const tty = input as Partial<ReadStream>
  if (options.keys && tty.isTTY === true && typeof tty.setRawMode === 'function')
    return keyPrompter(input as ReadStream, write)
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
        (c, i) =>
          `  ${err.dim(`${i + 1})`)} ${c.label ?? c.value}${c.value === fallback ? err.dim(' (default)') : ''}`,
      )
      for (;;) {
        write(`${ask(question)}\n${lines.join('\n')}\n${err.cyan('>')} `)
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
        write(`${ask(question)} ${err.dim(fallback ? '[Y/n]' : '[y/N]')} `)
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

/** A question with a cyan `?` in front when stderr has colour (leading blank lines stay in front). */
function ask(question: string): string {
  if (!err.enabled) return question
  const [, space = '', text = ''] = /^(\s*)([\s\S]*)$/.exec(question) ?? []
  return `${space}${err.cyan('?')} ${err.bold(text)}`
}

/** `name (detail)`: the detail dimmed. */
function label(text: string): string {
  const at = text.indexOf(' (')
  return at < 0 ? text : `${text.slice(0, at)}${err.dim(text.slice(at))}`
}

interface Key {
  name?: string
  ctrl?: boolean
}

/** Prompts read key by key on a terminal in raw mode: arrows (or j/k, or a number) and Enter. */
function keyPrompter(input: ReadStream, write: (text: string) => void): Prompter {
  emitKeypressEvents(input)
  const keys = <T>(onKey: (text: string, key: Key) => T | undefined): Promise<T> =>
    new Promise((resolve, reject) => {
      const done = () => {
        input.off('keypress', handler)
        input.setRawMode(false)
        input.pause()
      }
      const handler = (text: string | undefined, key: Key | undefined) => {
        if (key?.ctrl === true && (key.name === 'c' || key.name === 'd')) {
          done()
          write('\x1b[?25h\n')
          reject(new CliError('CANCELLED', 'cancelled: nothing more was done.'))
          return
        }
        const answer = onKey(text ?? '', key ?? {})
        if (answer !== undefined) {
          done()
          resolve(answer)
        }
      }
      input.setRawMode(true)
      input.resume()
      input.on('keypress', handler)
    })

  const answered = (question: string, answer: string) =>
    `${err.green('✓')} ${err.bold(question)} ${err.dim('·')} ${err.cyan(answer)}\n`

  return {
    async select<T extends string>(question: string, choices: readonly Choice<T>[], fallback: T) {
      const [, space = '', text = ''] = /^(\s*)([\s\S]*)$/.exec(question) ?? []
      let at = Math.max(
        0,
        choices.findIndex((c) => c.value === fallback),
      )
      const render = () =>
        choices
          .map((c, i) =>
            i === at
              ? `${err.cyan('❯')} ${err.cyan(c.label ?? c.value)}`
              : `  ${label(c.label ?? c.value)}`,
          )
          .join('\n')
      write(
        `${space}\x1b[?25l${err.cyan('?')} ${err.bold(text)} ${err.dim('↑↓ to move, enter to pick')}\n${render()}\n`,
      )
      const redraw = () => write(`\x1b[${choices.length}F\x1b[0J${render()}\n`)
      const picked = await keys<T>((typed, key) => {
        if (key.name === 'return' || key.name === 'enter') return choices[at]?.value
        if (key.name === 'up' || key.name === 'k') at = (at - 1 + choices.length) % choices.length
        else if (key.name === 'down' || key.name === 'j' || key.name === 'tab')
          at = (at + 1) % choices.length
        else if (/^[1-9]$/.test(typed) && Number(typed) <= choices.length) at = Number(typed) - 1
        else return undefined
        redraw()
        return undefined
      })
      write(`\x1b[${choices.length + 1}F\x1b[0J${answered(text, picked)}\x1b[?25h`)
      return picked
    },
    async confirm(question: string, fallback: boolean) {
      const [, space = '', text = ''] = /^(\s*)([\s\S]*)$/.exec(question) ?? []
      write(`${space}${err.cyan('?')} ${err.bold(text)} ${err.dim(fallback ? '(Y/n)' : '(y/N)')} `)
      const yes = await keys<boolean>((typed, key) => {
        if (key.name === 'return' || key.name === 'enter') return fallback
        if (typed.toLowerCase() === 'y') return true
        if (typed.toLowerCase() === 'n') return false
        return undefined
      })
      write(`\r\x1b[2K${answered(text, yes ? 'yes' : 'no')}`)
      return yes
    },
    close() {},
  }
}
