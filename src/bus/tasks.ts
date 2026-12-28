import { Effect, Schema } from "effect"
import type { Unavailable } from "../core/schema/errors.ts"
import { canonical } from "../core/schema/hash.ts"
import type { ChangeTask } from "../core/services/bus.ts"
import type { Client, Connection } from "./client.ts"
import { good } from "./client.ts"
import { Message, ownKinds } from "./wire.ts"
import { asOnBoard } from "./words.ts"

// The tasks of the board are only for whoever looks at it. Nothing reads them to decide.

const pageOf = 500
const List = Schema.Struct({ tasks: Schema.Array(Schema.Struct({ message: Message })), cursor: Schema.String })

const labelsOf = ({ change, owes, stage }: ChangeTask): Readonly<Record<string, string>> => ({
  kind: ownKinds.task,
  change,
  stage,
  ...(owes === null ? {} : { owes })
})

/** The ones that did not end. */
const openTasks = Effect.fnUntraced(function*(client: Client, connection: Connection) {
  const all: Array<Message> = []
  let after = ""
  while (true) {
    const { cursor, tasks } = yield* client.ask(connection, "GET", `/tasks?limit=${pageOf}${after}`).pipe(Effect.flatMap(good(List)))
    all.push(...tasks.map(({ message }) => message))
    if (tasks.length < pageOf) return all.filter(({ labels }) => labels["kind"] === ownKinds.task)
    after = `&after=${encodeURIComponent(cursor)}`
  }
})

/** The board's own labels start with `board.`. */
const ours = (labels: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(labels).filter(([name]) => !name.startsWith("board.")))

export const showTasks = Effect.fnUntraced(function*(client: Client, connection: Connection, wanted: ReadonlyArray<ChangeTask>) {
  const write = (path: string, body: object): Effect.Effect<void, Unavailable> =>
    client.ask(connection, "POST", path, { body }).pipe(Effect.flatMap(good(Schema.Unknown)), Effect.asVoid)
  const shown = new Map<string, Message>()
  const ended: Array<Message> = []
  const names = new Set<string>(wanted.map(({ change }) => change))
  for (const task of yield* openTasks(client, connection)) {
    const change = task.labels["change"] ?? ""
    // Two for one change: the answer to the first one was lost
    if (names.has(change) && !shown.has(change)) shown.set(change, task)
    else ended.push(task)
  }
  for (const one of wanted) {
    const task = shown.get(one.change)
    const text = asOnBoard(one.title)
    const labels = labelsOf(one)
    if (task === undefined) {
      yield* write("/tasks", { channel: `change/${one.change}`, text, labels })
      continue
    }
    const now = ours(task.labels)
    if (canonical(now) !== canonical(labels)) {
      const unset = Object.keys(now).filter((name) => !(name in labels))
      yield* write(`/messages/${task.id}/labels`, { set: labels, ...(unset.length === 0 ? {} : { unset }) })
    }
    if (task.text !== text) yield* write(`/messages/${task.id}/edit`, { text })
  }
  for (const task of ended) yield* write(`/tasks/${task.id}/cancel`, { reason: "the change is not open any more" })
})
