import { Clock, Effect } from "effect"
import { join } from "node:path"
import { makeBus } from "../../bus/index.ts"
import { Place } from "../../core/program/place.ts"
import { recordsBranch, recordsRef } from "../../core/records/places.ts"
import { bringChanges } from "../../core/records/push-changes.ts"
import type { Brought } from "../../core/records/push-changes.ts"
import { Refused, Unavailable } from "../../core/schema/errors.ts"
import { Commit } from "../../core/schema/ids.ts"
import type { Change } from "../../core/schema/records/change.ts"
import type { ChangeRow, SubmissionRow } from "../../core/schema/tables/index.ts"
import { Files, Git, Processes } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { Store, Stores } from "../../core/services/store.ts"
import type { ProjectWrites } from "../../core/services/store.ts"
import { Tree } from "../../core/services/tree.ts"
import { handOverAgain } from "../../core/stages/work/hand-over.ts"
import { rowOf } from "../../core/stages/work/opening.ts"
import { stateFolder } from "../../core/state/index.ts"
import { whereNow } from "../../core/tree/folder.ts"
import { layerQueue } from "../../core/tree/layer.ts"
import { finish } from "../../core/tree/receipt.ts"
import { changeRef, nameOf, saveRef, workspacesIn } from "../../core/workspaces/names.ts"
import { boardMark } from "../../dsh/supervisor/board-left.ts"
import { endLeft } from "../../dsh/supervisor/outside/left.ts"
import { rebuildLease, supervisorLease } from "../../dsh/supervisor/outside/leases.ts"
import { namesIn } from "../cleanup/old.ts"
import { batchesOf, enteredIn } from "./history.ts"
import type { Entered } from "./history.ts"
import { finishIntents, ownStore } from "./intents.ts"
import type { Line } from "./intents.ts"
import { beforeFolder, howIsIt, putAside } from "./old-store.ts"

// `mstack rebuild`: the state again, from the records and the branches. The store is the same file, and all that changes
// goes in one transaction: who is killed in the middle left the old one or the new one, and calling it again does it whole.

const running = (pid: string | number | undefined) =>
  new Refused({
    rule: "supervisor-running",
    says: `\`mstack supervise\` has this project: the process ${pid}. What it does would be in neither store`,
    satisfy: "End it with `mstack supervise --stop`, and call this again"
  })

/** It holds the two leases, and nobody has to stop the team for it. */
const another = (pid: string | undefined) =>
  new Refused({
    rule: "rebuild-running",
    says: `Another \`mstack rebuild\` is at work in this project: the process ${pid}`,
    satisfy: "Wait until it ends, and call this again only if it did not end well"
  })

/** The lease is in the store. With none that can be read, the server of the bus says who has it: it is below its `supervise`. */
const refuseSupervised = Effect.fnUntraced(function*(project: string) {
  const processes = yield* Processes
  for (const [variable, value] of Object.entries(boardMark(project))) {
    for (const { pid } of yield* processes.withMarker(variable, value)) {
      const its = (yield* processes.ancestors(pid)).find(({ command }) => /\ssupervise(\s|$)/.test(command))
      if (its !== undefined) return yield* running(its.pid)
    }
  }
})

/** A fetch leaves only the one of the remote, and no program reads that one. */
const bringRecords = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  if ((yield* git.resolve(project, recordsRef)) !== undefined) return []
  const theirs = yield* git.resolve(project, `refs/remotes/origin/${recordsBranch}`)
  if (theirs === undefined) return []
  yield* git.updateRef(project, recordsRef, theirs, null)
  return [{ what: "records", count: 1, says: `the branch ${recordsBranch} came from origin` }]
})

/** The commits of the open changes, before the store says that they are open. With none here, what a start does with them. */
const bringCommits = Effect.fnUntraced(function*(project: string, open: ReadonlyArray<Change>) {
  const git = yield* Git
  const files = yield* Files
  const { all, remote, why } = yield* bringChanges(project, open.map(({ name }) => name))
  const each = yield* Effect.forEach(open.map(rowOf), Effect.fnUntraced(function*({ name, writer }) {
    const { how, ours, theirs } = all.get(name)!
    const isSaved = how === "missing" && (yield* git.resolve(project, saveRef(nameOf(writer), "saves"))) !== undefined
    // With no folder here, a start makes it at the one that came
    const isBehind = how === "newer" && (yield* files.info(join(workspacesIn(project), nameOf(writer)))) !== undefined
    return { name, ours, theirs, how: isSaved || (how === "newer" && !isBehind) ? "last" as const : how }
  }))
  /** What to tell of the ones that go on. `why`: of the ones that nobody checks until their writer hands them over. */
  return (names: ReadonlyArray<string>, waiting: ReadonlyMap<string, string>) => {
    if (names.length === 0) return "there is none"
    const its = each.filter(({ name }) => names.includes(name))
    const isLast = ({ how, name }: typeof its[number]) => how === "last" && !waiting.has(name)
    const waits = its.filter(({ how, name }) => how !== "missing" && waiting.has(name))
    const say = (how: Brought["how"], text: (names: string) => string, print: (one: typeof its[number]) => string = ({ name }) => name) => {
      const those = its.filter((one) => how === "last" ? isLast(one) : one.how === how)
      return those.length === 0 ? [] : [text(those.map(print).join(", "))]
    }
    return [
      ...say("last", (names) => `are open at their last commit, and their checks and reviews run again: ${names}`),
      ...say("newer", (names) => `are open at a newer commit, that came from ${remote}, and the folder of their writer here is older: ${names}. The writer brings it with \`git fetch origin ${changeRef("<change>")}\` and merges it`),
      ...say("apart", (names) => `went on here and in another computer, and are open at the commit of here: ${names}. Nothing is sent over the other one`,
        ({ name, ours, theirs }) => `${name}, that is at ${ours} here and at ${theirs} in ${remote}`),
      ...say("missing", (names) => `are open, and no commit of them is here, so each one starts again from the base where it was opened: ${names}. Why: ${
        why !== undefined ? `${remote} did not give them: ${why}` : remote === undefined ? "this project sends its work to no remote (`merge.push` of mstack.yaml, and `git remote`)" : `${remote} does not have them`
      }`),
      ...(waits.length === 0 ? [] : [`are open, and nothing of them is checked until their writer hands them over: ${waits.map(({ name }) => `${name} (${waiting.get(name)})`).join(", ")}`]),
      ...(why === undefined || its.some(({ how }) => how === "missing") ? [] : [`it is not known whether ${remote} has newer ones: ${why}`])
    ].join(". And ")
  }
})

/** What says how things are now. What happened, what was spent and what runs is not in the records, so it stays. */
const ofNow = [
  "submission", "direction", "check_result", "review", "approval", "batch", "batch_member", "session", "inbox", "outbox",
  "unwritten_text", "bus_cursor", "duty_state", "flag"
] as const

const changeRow = (header: Change): ChangeRow => ({
  ...rowOf(header),
  state: header.outcome,
  ended_at: header.merged?.at ?? header.abandoned?.at ?? null
})

interface Handed {
  readonly submissions: ReadonlyArray<SubmissionRow>
  /** The ones with none, with why. */
  readonly waiting: ReadonlyMap<string, string>
}

/**
 * What each open change handed over last, so that its checks and its review run again. The report of its writer is only in
 * the store of before.
 */
const handedOver = Effect.fnUntraced(function*(project: string, open: ReadonlyArray<ChangeRow>) {
  const git = yield* Git
  const submissions: Array<SubmissionRow> = []
  const waiting = new Map<string, string>()
  for (const change of open) {
    const commit = yield* git.resolve(project, changeRef(change.name))
    if (commit === undefined) {
      waiting.set(change.name, "it handed over nothing yet")
      continue
    }
    const before = yield* (yield* Store).rows("submission", { change: change.name })
    yield* handOverAgain(change, Commit.make(commit), before).pipe(
      Effect.map((row) => void submissions.push(row)),
      Effect.catchTag("Refused", ({ says }) => Effect.sync(() => void waiting.set(change.name, says)))
    )
  }
  return { submissions, waiting } satisfies Handed
})

const writeAll = Effect.fnUntraced(function*(tx: ProjectWrites, { changes, entered, submissions }: {
  readonly changes: ReadonlyArray<ChangeRow>
  readonly entered: ReadonlyArray<Entered>
  readonly submissions: ReadonlyArray<SubmissionRow>
}) {
  for (const table of ofNow) yield* tx.remove(table, {})
  // The end of a cut `open` looks for its row, and writes its record
  const names = new Set<string>(changes.map(({ name }) => name))
  const cut = new Set((yield* tx.rows("intent", { kind: "open", done_at: null })).map(({ subject }) => subject))
  for (const { name, state } of yield* tx.rows("change")) {
    if (state !== "opening" || names.has(name) || !cut.has(name)) yield* tx.remove("change", { name })
  }
  for (const change of changes) yield* tx.put("change", change)
  for (const submission of submissions) yield* tx.insert("submission", submission)
  for (const batch of batchesOf(entered)) yield* tx.insert("batch", batch)
})

/** The base has them and their records say that they are open: the store was lost between the two. */
const closeEntered = Effect.fnUntraced(function*(all: ReadonlyArray<{ readonly header: Change; readonly its: Entered }>) {
  if (all.length === 0) return
  yield* Effect.gen(function*() {
    const where = yield* whereNow
    const tree = yield* Tree
    for (const { header, its } of all) {
      yield* finish(where, undefined, {
        batch: its.batch,
        from: its.before,
        to: its.link,
        key: yield* tree.key(its.link, "full"),
        members: [{
          change: header.name,
          item: header.item,
          line: header.line,
          writer: rowOf(header).writer,
          submission: 1 as never,
          reviewed: its.reviewed,
          link: its.link,
          rounds: 1 as never,
          approved_by: "supervisor"
        }]
      })
    }
  }).pipe(Effect.provide(layerQueue, ownStore))
})

export const rebuild = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  const files = yield* Files
  const git = yield* Git
  const lines: Array<Line> = [...yield* bringRecords(path)]
  // Before anything is touched: without them there is nothing to make it from
  const records = yield* Records
  yield* records.commit

  const state = stateFolder(path)
  const aside = join(beforeFolder(state), new Date(yield* Clock.currentTimeMillis).toISOString().replaceAll(":", "-"))
  const was = yield* howIsIt(state)
  if (was !== "whole") yield* refuseSupervised(path)
  // The one that was called before may have been killed after it moved it, and nobody read where
  const last = was === "none" ? [...yield* namesIn(beforeFolder(state))].sort().at(-1) : undefined
  if (last !== undefined) lines.push({ what: "old store", count: 1, says: `there was none here. The last one that was put aside is in ${join(beforeFolder(state), last)}` })
  // With none, what one that was killed left of it: SQLite would take it for a part of the new one
  if (was !== "whole") yield* putAside(state, aside)
  if (was === "damaged") {
    lines.push({ what: "old store", count: 1, says: `it was damaged, and it is in ${aside}` })
  }
  const store = yield* (yield* Stores).open(path)
  yield* store.lease(rebuildLease, "30 seconds").pipe(Effect.catchTag("LeaseTaken", ({ holder }) => another(holder.split("/")[0])))
  yield* store.lease(supervisorLease, "30 seconds").pipe(Effect.catchTag("LeaseTaken", ({ holder }) => running(holder.split("/")[0])))
  // With nobody that supervises, a dsh that is still there writes in this store
  yield* endLeft(path).pipe(Effect.provideService(Store, store))
  if (was === "whole") {
    lines.push(...yield* finishIntents(store))
    yield* files.makeFolder(aside, 0o700)
    yield* store.backup(join(aside, "state.db"))
    lines.push({ what: "old store", count: 1, says: `a copy of it is in ${aside}` })
  }

  const { base: branch } = yield* records.mstackYaml()
  const base = yield* git.resolve(path, `refs/heads/${branch}`)
  if (base === undefined) return yield* new Unavailable({ needs: branch, says: `the base is not in ${path}` })
  const entered = yield* enteredIn(path, base as Entered["link"])
  const changes = (yield* records.list("change")).map(({ value }) => value.header)
  const says = yield* bringCommits(path, changes.filter(({ outcome }) => outcome === "open"))
  const rows = changes.map(changeRow)
  const lost = changes.flatMap((header) => {
    const its = header.outcome === "open" ? entered.findLast(({ change }) => change === header.name) : undefined
    return its === undefined ? [] : [{ header, its }]
  })
  const isIn = new Set(lost.map(({ header }) => header.name))
  const open = rows.filter(({ name, state }) => state === "open" && !isIn.has(name))
  const { submissions, waiting } = yield* handedOver(path, open).pipe(Effect.provide(layerQueue, ownStore))

  // The log of the bus has messages that no row of the new store names, and each one would be taken for one of a stranger
  yield* (yield* makeBus(store, files, path)).newLog
  yield* store.transaction((tx) => writeAll(tx, { changes: rows, entered, submissions }))
  yield* closeEntered(lost)
  const ended = (yield* store.rows("change", { state: { in: ["merged", "abandoned"] } })).length
  return [
    ...lines,
    ...(lost.length === 0 ? [] : [{ what: "merged", count: lost.length, says: `were in the base and their records did not say it. Now they do: ${lost.map(({ header }) => header.name).join(", ")}` }]),
    { what: "ended changes", count: ended, says: "came from the records" },
    { what: "open changes", count: open.length, says: says(open.map(({ name }) => name), waiting) }
  ] satisfies ReadonlyArray<Line>
}).pipe(Effect.scoped)
