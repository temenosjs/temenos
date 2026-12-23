import { queryStarted } from 'temenos'

type Input = Record<string, unknown>
type Send = (command: unknown, ...rest: unknown[]) => Promise<unknown>

/** What the parts of a request say about it. Values are in `ExpressionAttributeValues`, never in here. */
const EXPRESSIONS = ['IndexName', 'KeyConditionExpression', 'FilterExpression', 'UpdateExpression']

/** `Query loans KeyConditionExpression memberId = :memberId`, `Get books { id }`. */
function describe(command: { input?: Input }): string {
  const input = command.input ?? {}
  // PartiQL is SQL already
  if (typeof input.Statement === 'string') return input.Statement
  const tables = input.RequestItems ? Object.keys(input.RequestItems).join(', ') : input.TableName
  const parts: unknown[] = [command.constructor.name.replace(/Command$/, ''), tables]
  if (input.Key) parts.push(`{ ${Object.keys(input.Key).join(', ')} }`)
  for (const name of EXPRESSIONS) if (input[name]) parts.push(name, input[name])
  return parts.filter(Boolean).join(' ')
}

/** `send` that reports every request to the app (ADR-191): slow requests, N+1 and `/metrics`. */
export const watched =
  (send: Send): Send =>
  (command, ...rest) => {
    const ended = queryStarted(describe(command as { input?: Input }))
    const at = rest.findIndex((arg) => typeof arg === 'function')
    if (at >= 0) {
      // the SDK's older style, with a callback
      const done = rest[at] as (...answer: unknown[]) => unknown
      rest[at] = (...answer: unknown[]) => {
        ended()
        return done(...answer)
      }
      return send(command, ...rest)
    }
    const sent = send(command, ...rest)
    sent.then(ended, ended)
    return sent
  }
