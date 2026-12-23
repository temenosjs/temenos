import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactGetCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { database } from 'temenos'
import { noteCondition, onlyBusy } from './classify'
import { watched } from './watch'

export type WriteItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number]

/** What DynamoDB takes in one transaction. */
export const MAX_WRITES = 100
/** How often a commit is tried again when another transaction holds one of its items. */
const RETRIES = 5

/** Read off a `database()` wrapper: the open transaction of the request (see temenos' database.ts). */
const ACTIVE = Symbol.for('temenos.activeTransaction')

/**
 * An open `transaction()`. DynamoDB has no transaction that stays open: it takes a list of writes and
 * does all or none. So the writes are collected here and sent together at the end.
 */
export class Writes {
  readonly items: WriteItem[] = []
}

export type Send = (command: unknown, ...rest: unknown[]) => Promise<unknown>

const joined = new WeakMap<DynamoDBDocumentClient, Send>()

/**
 * Makes `db.send()` collect the writes made inside `transaction()`. The client is changed in place, so
 * code that got it anywhere takes part. Returns the original `send`, for the plugin's own requests.
 */
export function joinTransactions(db: DynamoDBDocumentClient): Send {
  const known = joined.get(db)
  if (known) return known
  const wrapper = database(db) as unknown as Record<symbol, unknown>
  const original = watched(db.send.bind(db) as unknown as Send)
  Object.assign(db, {
    send(command: { input: Loose }, ...rest: unknown[]) {
      const open = wrapper[ACTIVE] as Writes | undefined
      if (open && !READS.some((read) => is(command, read))) {
        // the SDK's older style, with a callback as the last argument
        const done = rest.find((arg) => typeof arg === 'function') as Callback | undefined
        const result = collect(open, command)
        if (!done) return result
        result.then((output) => done(null, output), done)
        return
      }
      const sent = original(command, ...rest) as Promise<unknown> | undefined
      return sent?.catch((error: unknown) => {
        const several = is(command, TransactWriteCommand) && command.input.TransactItems
        noteCondition(error, (several as WriteItem[]) || [writeOf(command)])
        throw error
      })
    },
  })
  joined.set(db, original)
  return original
}

type Loose = Record<string, unknown>
type Callback = (error: unknown, output?: unknown) => void
type CommandClass = abstract new (...args: never[]) => unknown

const READS: CommandClass[] = [
  GetCommand,
  BatchGetCommand,
  QueryCommand,
  ScanCommand,
  TransactGetCommand,
]
const WRITES = [
  ['Put', PutCommand],
  ['Update', UpdateCommand],
  ['Delete', DeleteCommand],
] as const

/** By class, and by name when a library brought its own copy of the SDK. */
const is = (command: object, type: CommandClass) =>
  command instanceof type || command.constructor.name === type.name

/** What an action of a transaction can have. The other settings of a single write mean nothing in it. */
const ACTION = [
  'TableName',
  'Key',
  'Item',
  'UpdateExpression',
  'ConditionExpression',
  'ExpressionAttributeNames',
  'ExpressionAttributeValues',
  'ReturnValuesOnConditionCheckFailure',
]

function writeOf(command: { input: Loose }): WriteItem | undefined {
  const kind = WRITES.find(([, type]) => is(command, type))?.[0]
  if (!kind) return undefined
  const entries = Object.entries(command.input).filter(([key]) => ACTION.includes(key))
  return { [kind]: Object.fromEntries(entries) } as WriteItem
}

async function collect(open: Writes, command: { input: Loose }): Promise<object> {
  const { input } = command
  const write = writeOf(command)
  if (write) {
    if (input.ReturnValues && input.ReturnValues !== 'NONE')
      throw new Error(
        `ReturnValues: '${input.ReturnValues}' cannot work inside transaction(): the write happens at its end, so there is nothing to return yet. Read the item first, or do this write outside.`,
      )
    open.items.push(write)
    return { $metadata: {} }
  }
  if (is(command, TransactWriteCommand)) {
    open.items.push(...((input.TransactItems ?? []) as WriteItem[]))
    return { $metadata: {} }
  }
  if (is(command, BatchWriteCommand)) {
    const tables = (input.RequestItems ?? {}) as Record<
      string,
      { PutRequest?: { Item: Loose }; DeleteRequest?: { Key: Loose } }[]
    >
    for (const [TableName, requests] of Object.entries(tables))
      for (const { PutRequest, DeleteRequest } of requests) {
        if (PutRequest) open.items.push({ Put: { TableName, ...PutRequest } })
        if (DeleteRequest) open.items.push({ Delete: { TableName, ...DeleteRequest } })
      }
    return { $metadata: {}, UnprocessedItems: {} }
  }
  throw new Error(
    `${command.constructor.name} cannot take part in transaction(). Use the commands of @aws-sdk/lib-dynamodb (PutCommand, UpdateCommand, DeleteCommand, TransactWriteCommand), or send this one outside.`,
  )
}

/** Sends the writes: all of them happen, or none. */
export async function commit(send: Send, { items }: Writes): Promise<void> {
  if (items.length === 0) return
  if (items.length > MAX_WRITES)
    throw new Error(
      `transaction() has ${items.length} writes, and DynamoDB takes at most ${MAX_WRITES} at once (events and audit entries count too). Split the work into several transactions.`,
    )
  for (let attempt = 1; ; attempt++) {
    try {
      await send(new TransactWriteCommand({ TransactItems: items }))
      return
    } catch (error) {
      // someone else is writing one of these items at this moment: nothing happened, so try again
      if (attempt > RETRIES || !onlyBusy(error)) {
        noteCondition(error, items)
        throw error
      }
      await Bun.sleep(Math.random() * 20 * 2 ** attempt)
    }
  }
}
