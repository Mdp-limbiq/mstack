import { Effect } from "effect"
import { titleOf } from "../schema/body.ts"
import { printRows } from "../schema/codec.ts"
import { Misused } from "../schema/errors.ts"
import { broughtFiles, decisionLogColumns } from "../schema/records/index.ts"
import type { RecordKindName } from "../schema/records/index.ts"
import { Records } from "../services/records.ts"
import { hasMany, wrongId } from "./kinds.ts"

// `record get` and `record list`. The decision log and what production brought are read with them, though they are not one record.

/** What production brings, and what a list says of each one. */
const brought = {
  measure: Effect.map(Effect.flatMap(Records, ({ measures }) => measures), (all) => ({
    text: broughtFiles.measures.printAll(all),
    ones: all.map((one) => ({ one, title: `${one.measure}: ${one.value} ${one.unit}` }))
  })),
  bill: Effect.map(Effect.flatMap(Records, ({ bills }) => bills), (all) => ({
    text: broughtFiles.bills.printAll(all),
    ones: all.map((one) => ({ one, title: `${one.provider}, ${one.month}: ${one.amount} ${one.currency}` }))
  })),
  "provider-notice": Effect.map(Effect.flatMap(Records, ({ notices }) => notices), (all) => ({
    text: broughtFiles.notices.printAll(all),
    ones: all.map((one) => ({ one, title: `${one.provider}, ${one.kind}: ${one.text}` }))
  }))
} as const
export type BroughtKind = keyof typeof brought
export type Readable = RecordKindName | "decision-log" | BroughtKind
const isBrought = (kind: Readable): kind is BroughtKind => kind in brought

export const getRecord = Effect.fnUntraced(function*(kind: Readable, id: string) {
  const records = yield* Records
  if (kind === "decision-log") {
    if (id !== "") return yield* new Misused({ says: "there is only one `decision-log`, and it takes no id" })
    return { kind, id, rev: 0, text: printRows(decisionLogColumns, yield* records.decisionLog) }
  }
  if (isBrought(kind)) {
    if (id !== "") return yield* new Misused({ says: `\`${kind}\` is all of them, and takes no id` })
    return { kind, id, rev: 0, text: (yield* brought[kind]).text }
  }
  const wrong = wrongId(kind, id)
  if (wrong !== undefined) return yield* new Misused({ says: wrong })
  const { text, value } = yield* records.get(kind, id)
  return { kind, id, rev: value.header.rev, text }
})

const nameOf = (header: object): string | undefined => {
  const { goal, name, question } = header as Readonly<Record<string, unknown>>
  return [name, question, goal].find((one) => typeof one === "string") as string | undefined
}

export const listRecords = Effect.fnUntraced(function*(kind: Readable) {
  const records = yield* Records
  if (kind === "decision-log") {
    return (yield* records.decisionLog).map((row) => ({ id: row.at as string, title: `${row.subject}: ${row.decision}`, header: { ...row } as Record<string, unknown> }))
  }
  if (isBrought(kind)) {
    return (yield* brought[kind]).ones.map(({ one, title }) => ({ id: one.at as string, title, header: { ...one } as Record<string, unknown> }))
  }
  return (yield* records.list(kind)).map(({ id, value }) => ({
    id: hasMany(kind) ? id : kind,
    title: titleOf(value) ?? nameOf(value.header) ?? id,
    header: { ...value.header } as Record<string, unknown>
  }))
})
