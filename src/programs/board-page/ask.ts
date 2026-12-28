import { Effect, Schema, Stream } from "effect"
import { inbox } from "../../core/program/contracts/inbox.ts"
import type { InboxItem } from "../../core/program/contracts/inbox.ts"
import { progress } from "../../core/program/contracts/progress.ts"
import { record } from "../../core/program/contracts/record.ts"
import { status } from "../../core/program/contracts/status.ts"
import type { Project } from "../../core/program/place.ts"
import type { RecordKindName } from "../../core/schema/records/index.ts"
import { Ask } from "../../notifier/ask.ts"

// What the page is made of. It is asked of the same programs that the controller uses, here or on the server of the
// project, so the page has no way of its own to know how the work goes.

// ---------------------------------------------------------------- what the page reads of each record

const optional = <S extends Schema.Constraint>(schema: S) => Schema.optionalKey(Schema.NullOr(schema))
const { String: Text } = Schema
const heads = {
  change: Schema.Struct({ item: Schema.NullOr(Text), outcome: Text, merged: optional(Schema.Struct({ at: Text })) }),
  backlog: Schema.Struct({ request: Schema.NullOr(Schema.String) }),
  request: Schema.Struct({ state: Text, limit_draft: optional(Schema.Unknown), product: optional(Schema.Struct({ way: Text })) }),
  decision: Schema.Struct({ state: Text }),
  notice: Schema.Struct({ kind: Text }),
  architecture: Schema.Struct({}),
  project: Schema.Struct({ owner_language: Text })
} as const satisfies Partial<Record<RecordKindName, Schema.Codec<unknown, unknown>>>
type Heads = { readonly [K in keyof typeof heads]: (typeof heads)[K]["Type"] }

export interface Listed<K extends keyof Heads> {
  readonly id: string
  readonly title: string
  readonly header: Heads[K]
}

export type StatusLine = (typeof status.forms.only.output)["Type"]
export type Waiting = typeof InboxItem.Type

export interface BoardFacts {
  readonly project: string
  readonly status: ReadonlyArray<StatusLine>
  /** The same that is at the end of each answer in the chat. */
  readonly progress: string
  /** What it says of the team, when the team is what stopped. */
  readonly teamDown: string | undefined
  readonly inbox: ReadonlyArray<Waiting>
  readonly records: { readonly [K in Exclude<keyof Heads, "project">]: ReadonlyArray<Listed<K>> }
}

/** The page asks, and not the chat: what a chat was woken for is still for it to take. */
const caller = { _tag: "Service" } as const

const listOf = <K extends keyof Heads>(project: Project, kind: K) =>
  Effect.gen(function*() {
    const { ask } = yield* Ask
    const read = Schema.decodeUnknownOption(heads[kind] as unknown as Schema.Codec<Heads[K], unknown>)
    const all = yield* Stream.runCollect(ask(record, "list", { kind }, { caller, project }))
    return all.flatMap(({ header, id, title }): ReadonlyArray<Listed<K>> => {
      const head = read(header)
      return head._tag === "Some" ? [{ id, title, header: head.value }] : []
    })
  })

export const ownerLanguage = (project: Project) =>
  Effect.map(listOf(project, "project"), ([one]) => one?.header.owner_language ?? "es")

export const readFacts = Effect.fnUntraced(function*(project: Project) {
  const { ask } = yield* Ask
  const asked = { caller, project }
  // One after another: a server has one connection, and each of these opens the store
  const lines = yield* Stream.runCollect(ask(status, "only", {}, asked))
  const [now] = yield* Stream.runCollect(ask(progress, "only", {}, asked))
  const facts: BoardFacts = {
    project: project.name,
    status: lines,
    progress: now?.line ?? "",
    teamDown: now?.team_down,
    inbox: (yield* Stream.runCollect(ask(inbox, "only", {}, asked))).flatMap((one) => ("class" in one ? [one] : [])),
    records: {
      change: yield* listOf(project, "change"),
      backlog: yield* listOf(project, "backlog"),
      request: yield* listOf(project, "request"),
      decision: yield* listOf(project, "decision"),
      notice: yield* listOf(project, "notice"),
      architecture: yield* listOf(project, "architecture")
    }
  }
  return facts
})
