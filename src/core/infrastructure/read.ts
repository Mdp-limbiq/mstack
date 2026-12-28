import { Effect, Result } from "effect"
import { flagToRaise, raiseFlag } from "../duties/state/raise-flag.ts"
import type { NewFlag } from "../duties/state/raise-flag.ts"
import type { Call } from "../program/contract.ts"
import type { Brought, BroughtName } from "../schema/records/brought.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import { billsFile, eventsOfBills, flagsOfBills } from "./bills.ts"
import type { InfraEvent } from "./events.ts"
import { bringEvidence, flagOfLeftOut, readLines } from "./evidence.ts"
import type { EvidenceFile, LeftOut } from "./evidence.ts"
import { eventsOfLeaks, leaksFile } from "./leaks.ts"
import { measuresFile } from "./measures.ts"
import { eventsOfNotices, noticesFile } from "./notices.ts"
import { eventsOfReleases, releasesFile, writeReleases } from "./releases.ts"
import { infrastructureCto } from "./route.ts"
import { bringEvents } from "./state.ts"
import { readTriggers } from "./triggers.ts"

// `infrastructure read`: a program with no model, that the supervisor starts at its hours.

/** The subject of its intent. The one of a move is the stage. */
export const reading = "read"

/** A leak goes first: nothing else of production is as urgent. */
export const readingParts = ["leaks", "releases", "bills", "notices", "triggers"] as const
export type ReadingPart = (typeof readingParts)[number]

const nothingCame = { added: 0, left_out: 0, told: [] as ReadonlyArray<string> }

/** While nobody settled the last one of a file, another one would say the same. */
const tellLeftOut = Effect.fnUntraced(function*(file: EvidenceFile<any, any>, leftOut: ReadonlyArray<LeftOut>) {
  if (leftOut.length === 0) return
  const store = yield* Store
  if ((yield* store.row("flag", { subject: file.name, state: "open" })) !== undefined) return
  yield* raiseFlag(store, { ...flagOfLeftOut(file, leftOut), to: infrastructureCto })
})

const raiseAll = Effect.fnUntraced(function*(flags: ReadonlyArray<NewFlag>) {
  const store = yield* Store
  yield* Effect.forEach(flags, (flag) => Effect.flatMap(flagToRaise(store, flag), (raise) => store.transaction(raise)), { discard: true })
})

const tell = (events: ReadonlyArray<InfraEvent>) =>
  Effect.map(bringEvents(events), (told) => told.map(({ kind, subject }) => `${kind} of ${subject}`))

/** The lines of a file that the records do not have yet, as rows of theirs. */
const takeRows = Effect.fnUntraced(function*<K extends BroughtName, L extends { readonly at: string }>(commit: string, name: K, file: EvidenceFile<L, Brought[K][number]>) {
  const { kept, leftOut } = yield* readLines(commit, file)
  const records = yield* Records
  const had = new Set((yield* records[name]).map(file.written))
  const fresh = [...new Map(kept.map((one) => [file.written(one), one])).entries()].flatMap(([row, one]) => (had.has(row) ? [] : [one]))
  if (fresh.length > 0) {
    const what = fresh.length === 1 ? name.slice(0, -1) : name
    yield* records.write({ [name]: fresh, message: `Add ${fresh.length} ${what} of production`, by: "infrastructure" })
  }
  yield* tellLeftOut(file, leftOut)
  return { ...nothingCame, added: fresh.length, left_out: leftOut.length }
})

const takeReleases = Effect.fnUntraced(function*(commit: string) {
  const { kept, leftOut } = yield* readLines(commit, releasesFile)
  const { added, flags } = yield* writeReleases(kept)
  yield* tellLeftOut(releasesFile, leftOut)
  yield* raiseAll(flags)
  return { ...nothingCame, added, left_out: leftOut.length }
})

const takeLeaks = Effect.fnUntraced(function*(commit: string) {
  const { kept, leftOut } = yield* readLines(commit, leaksFile)
  const told = yield* Effect.flatMap(eventsOfLeaks(kept), tell)
  yield* tellLeftOut(leaksFile, leftOut)
  return { ...nothingCame, left_out: leftOut.length, told }
})

const notRead = { missing: [] as ReadonlyArray<string>, triggers: [] as ReadonlyArray<{ readonly trigger: string; readonly reached: string; readonly value: number | null; readonly at: string | null }> }

const lookAtTriggers = Effect.map(readTriggers, ({ missing, told, triggers }) => ({
  told,
  missing,
  triggers: triggers.map(({ reached, subject, values }) => ({ trigger: subject, reached: reached as string, value: values.at(-1)?.value ?? null, at: values.at(-1)?.at ?? null }))
}))

/** What each part brings, and then what the records ask for, that an earlier reading may have been cut before it said. */
const parts = {
  leaks: { take: takeLeaks, look: Effect.succeed({ ...notRead, told: [] as ReadonlyArray<string> }) },
  releases: { take: takeReleases, look: Effect.map(Effect.flatMap(eventsOfReleases, tell), (told) => ({ ...notRead, told })) },
  bills: {
    take: (commit: string) => takeRows(commit, "bills", billsFile),
    look: Effect.gen(function*() {
      yield* Effect.flatMap(flagsOfBills, raiseAll)
      return { ...notRead, told: yield* Effect.flatMap(eventsOfBills, tell) }
    })
  },
  notices: { take: (commit: string) => takeRows(commit, "notices", noticesFile), look: Effect.map(Effect.flatMap(eventsOfNotices, tell), (told) => ({ ...notRead, told })) },
  triggers: { take: (commit: string) => takeRows(commit, "measures", measuresFile), look: lookAtTriggers }
} as const

const readPart = Effect.fnUntraced(function*(part: ReadingPart, branch: string | undefined) {
  const { look, take } = parts[part]
  const taken = branch === undefined ? Result.succeed(nothingCame) : yield* Effect.result(take(branch))
  const seen = yield* Effect.result(look)
  const came = Result.getOrElse(taken, () => nothingCame)
  const { told, ...rest } = Result.getOrElse(seen, () => ({ ...notRead, told: [] }))
  return { ...came, ...rest, told: [...came.told, ...told], failures: [...(Result.isFailure(taken) ? [taken.failure] : []), ...(Result.isFailure(seen) ? [seen.failure] : [])] }
})

/** A part that cannot be read leaves the others read. With no way to the remote, what is in the records is looked at all the same. */
const readParts = Effect.fnUntraced(function*(which: ReadonlyArray<ReadingPart>) {
  const brought = yield* Effect.result(bringEvidence)
  const branch = Result.isSuccess(brought) ? brought.success : undefined
  const all = yield* Effect.forEach(which, (part) => readPart(part, branch))
  if (Result.isFailure(brought)) return yield* Effect.fail(brought.failure)
  const [failed] = all.flatMap(({ failures }) => failures)
  if (failed !== undefined) return yield* Effect.fail(failed)
  return {
    branch: branch ?? null,
    added: all.reduce((sum, { added }) => sum + added, 0),
    left_out: all.reduce((sum, { left_out }) => sum + left_out, 0),
    triggers: all.flatMap(({ triggers }) => triggers),
    told: all.flatMap(({ told }) => told),
    missing: all.flatMap(({ missing }) => missing)
  }
})

/**
 * Its intent is what says when production was read for the last time, so one that did not end leaves none, and one of only a
 * part neither: the rest is still to be read at its hour.
 */
export const readInfrastructure = Effect.fnUntraced(function*(call: Pick<Call, "kept"> = {}, only?: ReadingPart) {
  const store = yield* Store
  if (only !== undefined) {
    const output = yield* readParts([only])
    yield* store.transaction((tx) => keepAnswer(tx, call, output))
    return output
  }
  const id = yield* store.transaction((tx) => tx.intend({ kind: "infrastructure", subject: reading, data: {} }))
  const forget = store.transaction((tx) => tx.remove("intent", { id }))
  return yield* Effect.gen(function*() {
    const output = yield* readParts(readingParts)
    yield* store.transaction((tx) => Effect.andThen(tx.settle(id), keepAnswer(tx, call, output)))
    return output
  }).pipe(Effect.onError(() => Effect.ignore(forget)))
})

/** When production was read for the last time, or undefined. */
export const lastReading = Effect.gen(function*() {
  const row = yield* (yield* Store).row("intent", { kind: "infrastructure", subject: reading, done_at: { not: null } }, { order: ["-at"] })
  return row === undefined ? undefined : Date.parse(row.at)
})
