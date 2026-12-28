import { Clock, Effect, Result } from "effect"
import { together } from "../records/refusals.ts"
import { ended } from "../schema/body.ts"
import { editHeader, parseMarkdown } from "../schema/codec.ts"
import { Day } from "../schema/ids.ts"
import type { DatedId } from "../schema/ids.ts"
import { acceptRecord, recordKinds } from "../schema/records/index.ts"
import { proposedHeading } from "../schema/records/architecture.ts"
import type { Architecture } from "../schema/records/architecture.ts"
import type { StageId } from "../schema/records/architecture-stage.ts"
import { under } from "../schema/records/record.ts"
import type { RecordOf } from "../schema/records/record.ts"
import type { ValueOf } from "../services/records.ts"

// The heading `Proposed` of a target or of a stage: the whole text of its file, byte for byte, in a block of code. It is the
// only place where that text is until it is decided.

export type Proposed =
  | {
    readonly kind: "target"
    /** The one that `target.md` had when it was written, as its header says. Undefined: it says none. */
    readonly rev: number | undefined
    readonly value: ValueOf<"architecture-target">
  }
  | { readonly kind: "stage"; readonly rev: number | undefined; readonly value: ValueOf<"architecture-stage"> }

export const today = Effect.map(Clock.currentTimeMillis, (millis) => Day.make(new Date(millis).toISOString().slice(0, 10)))

/** A fence that no line of the text closes. */
export const inBlock = (text: string): string => {
  const longest = Math.max(2, ...[...text.matchAll(/^ {0,3}(`+)/gm)].map((match) => match[1]!.length))
  const fence = "`".repeat(longest + 1)
  return `\n${fence}markdown\n${ended(text)}${fence}\n`
}

const outOfBlock = (section: string) => section.split("\n").slice(1, -1).join("\n")

/** What only a program says of the file, whatever the text says of it. The `state` of a stage is written again when it is decided. */
const ofPrograms = (kind: "target" | "stage", id: DatedId, current: StageId | null) =>
  kind === "target" ? { rev: 1, from: id, stage: current } : { rev: 1, from: id, state: "next" }

const isHeader = (header: unknown): header is Readonly<Record<string, unknown>> => header !== null && typeof header === "object" && !Array.isArray(header)

/** Reads it, with the rules of its own record. Undefined: it is of a change, or nobody wrote it. */
export const readProposed = Effect.fnUntraced(function*(id: DatedId, record: RecordOf<Architecture>, current: StageId | null) {
  const { kind } = record.header
  const section = under(record, proposedHeading)
  if (kind === "change" || section === "") return undefined
  const text = ended(outOfBlock(section))
  const { header } = yield* Effect.fromResult(parseMarkdown(text))
  // Words that are not a header have nothing to change, and the schema says what is wrong with them
  const whole = isHeader(header) ? yield* Effect.fromResult(editHeader(text, ofPrograms(kind, id, current))) : text
  const day = yield* today
  const raw = isHeader(header) ? header["rev"] : undefined
  const rev = typeof raw === "number" ? raw : undefined
  if (kind === "stage") {
    const read = acceptRecord(recordKinds["architecture-stage"], whole, day)
    return Result.isFailure(read) ? yield* together(read.failure) : { kind, rev, value: read.success } satisfies Proposed
  }
  const read = acceptRecord(recordKinds["architecture-target"], whole, day)
  if (Result.isFailure(read)) return yield* together(read.failure)
  return { kind, rev, value: read.success } satisfies Proposed
})
