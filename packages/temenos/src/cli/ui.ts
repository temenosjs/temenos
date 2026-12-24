/**
 * How `tmn` looks in a terminal: colours, marks, tables, spinners (ADR-104).
 *
 * Styling only ever adds colour and marks around the same words. When a stream is not a terminal, or
 * `NO_COLOR` is set, or `TERM=dumb`, or the answer is `--json`, every helper returns its text unchanged,
 * so scripts, CI logs and pipes read exactly the plain output. `FORCE_COLOR` (not `0`) turns colour on
 * without a terminal. The runner sets the state once per run with `configureUi`.
 */

type Env = Readonly<Record<string, string | undefined>>

/** Should a stream get colour? */
export function wantsColor(isTTY: boolean | undefined, env: Env = process.env): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') return env.FORCE_COLOR !== '0'
  if (env.TERM === 'dumb') return false
  return isTTY === true
}

interface UiState {
  stdout: boolean
  stderr: boolean
  /** A spinner may redraw its line (stderr is a real terminal, not only forced colour). */
  live: boolean
  write: (text: string) => void
}

const state: UiState = { stdout: false, stderr: false, live: false, write: () => {} }

/** Set by the runner before a command runs. */
export function configureUi(options: Partial<UiState>): void {
  Object.assign(state, options)
}

const sgr =
  (open: number, close: number, on: () => boolean) =>
  (text: string): string =>
    on() && text !== '' ? `\x1b[${open}m${text}\x1b[${close}m` : text

function palette(on: () => boolean) {
  return {
    get enabled() {
      return on()
    },
    bold: sgr(1, 22, on),
    dim: sgr(2, 22, on),
    italic: sgr(3, 23, on),
    underline: sgr(4, 24, on),
    red: sgr(31, 39, on),
    green: sgr(32, 39, on),
    yellow: sgr(33, 39, on),
    blue: sgr(34, 39, on),
    magenta: sgr(35, 39, on),
    cyan: sgr(36, 39, on),
    gray: sgr(90, 39, on),
    /** `'tmn …'` and `tmn …` command lines inside a sentence, in cyan. */
    commands: (text: string) =>
      on()
        ? text.replace(/'((?:tmn|bun|bunx) [^']+)'/g, (_, c: string) => `'${sgr(36, 39, on)(c)}'`)
        : text,
  }
}

/** Styles for text on stdout (`ctx.print`). */
export const out = palette(() => state.stdout)
/** Styles for text on stderr (`ctx.log`, errors, prompts). */
export const err = palette(() => state.stderr)
export type Palette = typeof out

/**
 * Text that came from outside (a stored message, an id a broker carried, a saved error) made safe to
 * print: a terminal obeys control characters, so a crafted value could retitle the window, erase
 * lines, draw a fake result or show a link that goes elsewhere. Every C0 and C1 control (so every
 * escape sequence, also the ones a bell or a string terminator ends) and every character that turns
 * the reading direction round becomes a visible mark. Tabs and newlines stay.
 */
export function plain(text: string): string {
  return String(text).replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    '\ufffd',
  )
}

/** `plain()` for a value that belongs on one line of a table: line breaks and tabs become spaces. */
export function plainLine(text: string): string {
  return plain(text).replace(/[\t\n]/g, ' ')
}

/**
 * A line with stored values in it: every `${value}` goes through `plain()`, the text of the template
 * itself is kept. The one way commands print what a database or a broker gave them.
 * @example ctx.print(stored`message   ${letter.message.id} from ${letter.message.source}`)
 */
export function stored(parts: TemplateStringsArray, ...values: unknown[]): string {
  let text = parts[0] ?? ''
  for (let i = 0; i < values.length; i++) text += plain(String(values[i])) + (parts[i + 1] ?? '')
  return text
}

/** The length of `text` as it shows on screen (colour codes take no room). */
export function visibleLength(text: string): number {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape codes is the point
  return text.replace(/\x1b\[[\d;]*m/g, '').length
}

/** `text` padded to `width` visible columns. */
export function pad(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleLength(text)))
}

/** Status marks: words without colour, symbols with it. */
export function mark(status: 'ok' | 'warn' | 'error' | 'skipped', p: Palette = out): string {
  if (!p.enabled) return { ok: 'ok   ', warn: 'warn ', error: 'FAIL ', skipped: 'skip ' }[status]
  return {
    ok: p.green('✓'),
    warn: p.yellow('!'),
    error: p.red('✗'),
    skipped: p.gray('–'),
  }[status]
}

/** One check of `tmn doctor` or `tmn plugin check`. */
export interface CheckLine {
  id: string
  status: 'ok' | 'warn' | 'error' | 'skipped'
  message: string
}

/**
 * The lines for a list of checks. Plain: `ok    id: message`. With colour: a mark, the id in bold, the
 * message (red when it failed), and a closing count.
 */
export function checkLines(checks: readonly CheckLine[], p: Palette = out): string[] {
  const lines: string[] = []
  for (const c of checks) {
    const [first = '', ...rest] = c.message.split('\n')
    if (!p.enabled) {
      lines.push(`${mark(c.status, p)} ${c.id}: ${first}`)
      for (const line of rest) lines.push(`       ${line}`)
      continue
    }
    const text = c.status === 'error' ? p.red(first) : c.status === 'skipped' ? p.dim(first) : first
    lines.push(`${mark(c.status, p)} ${p.bold(c.id)} ${p.dim('·')} ${p.commands(text)}`)
    for (const line of rest) lines.push(`    ${p.dim(line)}`)
  }
  if (p.enabled && checks.length) {
    const count = (s: CheckLine['status']) => checks.filter((c) => c.status === s).length
    const parts = [
      p.green(`${count('ok')} passed`),
      ...(count('warn') ? [p.yellow(`${count('warn')} to look at`)] : []),
      ...(count('error') ? [p.red(`${count('error')} failed`)] : []),
      ...(count('skipped') ? [p.dim(`${count('skipped')} skipped`)] : []),
    ]
    lines.push('', parts.join(p.dim(' · ')))
  }
  return lines
}

/** Columns lined up, the first row as a header. `paint` colours a cell after it is padded. */
export function table(
  rows: readonly (readonly string[])[],
  paint?: (cell: string, column: number, row: number) => string,
  p: Palette = out,
): string {
  const widths =
    rows[0]?.map((_, i) => Math.max(...rows.map((r) => visibleLength(r[i] ?? '')))) ?? []
  return rows
    .map((row, r) => {
      const cells = row.map((cell, i) => (i === row.length - 1 ? cell : pad(cell, widths[i] ?? 0)))
      const shown = cells.map((cell, i) => {
        if (r === 0) return p.dim(p.bold(cell))
        return paint ? paint(cell, i, r) : cell
      })
      return shown.join('  ').trimEnd()
    })
    .join('\n')
}

/** A unified diff with `+` lines green, `-` lines red and `@@` lines cyan. */
export function colorDiff(diff: string, p: Palette = out): string {
  if (!p.enabled) return diff
  return diff
    .split('\n')
    .map((line) =>
      line.startsWith('+++') || line.startsWith('---')
        ? p.bold(line)
        : line.startsWith('+')
          ? p.green(line)
          : line.startsWith('-')
            ? p.red(line)
            : line.startsWith('@@')
              ? p.cyan(line)
              : line,
    )
    .join('\n')
}

/** An HTTP method in its colour. */
export function method(name: string, p: Palette = out): string {
  const verb = name.trim()
  const paint =
    verb === 'GET'
      ? p.green
      : verb === 'POST'
        ? p.yellow
        : verb === 'PUT' || verb === 'PATCH'
          ? p.blue
          : verb === 'DELETE'
            ? p.red
            : p.magenta
  return paint(name)
}

/** "Next:" steps, each command in cyan. */
export function steps(title: string, lines: readonly string[], p: Palette = out): string {
  return `${p.bold(title)}\n${lines
    .map((line) => {
      const at = line.search(/\s+#/)
      return at < 0 ? `  ${p.cyan(line)}` : `  ${p.cyan(line.slice(0, at))}${p.dim(line.slice(at))}`
    })
    .join('\n')}`
}

/** A sentence that something worked: `✓ text` with colour, `text` without. */
export function success(text: string, p: Palette = out): string {
  return p.enabled ? `${p.green('✓')} ${p.commands(text)}` : text
}

/** A note: `Note: text`, in yellow with colour. */
export function note(text: string, p: Palette = out): string {
  return p.enabled ? `${p.yellow('note')} ${p.commands(text)}` : `Note: ${text}`
}

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

/**
 * Runs a subprocess while a spinner on stderr says what it does; its own stderr is kept and shown only
 * when it fails. Without a live terminal it writes `label ...` and lets the subprocess print as before.
 * Resolves to whether the subprocess exited 0.
 */
export async function spawnStep(
  label: string,
  cmd: string[],
  cwd: string,
  options: { quiet?: boolean } = {},
): Promise<boolean> {
  if (!state.live) {
    state.write(`${label} ...\n`)
    try {
      const stderr = options.quiet ? 'ignore' : 'inherit'
      return (await Bun.spawn(cmd, { cwd, stdout: 'ignore', stderr }).exited) === 0
    } catch {
      return false
    }
  }
  const started = performance.now()
  let frame = 0
  const draw = () =>
    state.write(`\r\x1b[2K${err.cyan(FRAMES[frame++ % FRAMES.length] ?? '')} ${label}`)
  state.write('\x1b[?25l')
  draw()
  const timer = setInterval(draw, 80)
  let ok = false
  let output = ''
  try {
    const child = Bun.spawn(cmd, { cwd, stdout: 'ignore', stderr: 'pipe' })
    const [code, text] = await Promise.all([child.exited, new Response(child.stderr).text()])
    ok = code === 0
    output = text
  } catch (error) {
    output = error instanceof Error ? error.message : String(error)
  } finally {
    clearInterval(timer)
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  state.write(
    `\r\x1b[2K${ok ? err.green('✓') : err.red('✗')} ${label} ${err.dim(`${seconds}s`)}\n\x1b[?25h`,
  )
  if (!ok && output.trim()) state.write(`${err.dim(output.trimEnd())}\n`)
  return ok
}
