/** An expected failure of a command: the message is for the person, the code is for scripts and agents. */
export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** Process exit code: `1` for a failed command, `2` for wrong usage. */
    readonly exitCode: 1 | 2 = 1,
    /** Structured detail for `--json` (for example the failing checks of `tmn doctor`). */
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'CliError'
  }
}
