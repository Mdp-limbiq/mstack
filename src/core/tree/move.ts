import { Effect } from "effect"
import type { MergeResult } from "../program/contracts/merge.ts"
import { printAddress } from "../schema/address.ts"
import { Unavailable } from "../schema/errors.ts"
import type { ChangeName, Commit } from "../schema/ids.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { untilStopped } from "../serve/sides.ts"
import { Files } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import type { Published, TreeError } from "../services/tree.ts"
import { Workspaces } from "../services/workspaces.ts"
import { beforeAdvance, intend, putBack } from "./batch.ts"
import { factsOf, raiseFlag } from "./flag.ts"
import type { Where } from "./folder.ts"
import { inTheWay } from "./in-the-way.ts"
import type { InTheWay } from "./in-the-way.ts"
import { freeOfLocks } from "./publish.ts"
import { finish, isOfTheChange } from "./receipt.ts"
import type { Publishing } from "./receipt.ts"
import { tellInTheWay } from "./tell.ts"

// The move of the base by the queue: what is said when it cannot be, and what follows when it was.

export type Moved = typeof MergeResult.Type

/** The base goes from one commit to the other, and these changes wait for it. */
interface BaseMove {
  readonly from: Commit
  readonly to: Commit
  readonly changes: ReadonlyArray<ChangeName>
  /** What a flag about it is about. */
  readonly subject: string
}

export const moveOf = ({ batch, from, members, to }: Omit<Publishing, "key">): BaseMove => ({ from, to, changes: members.map(({ change }) => change), subject: batch })

// ---------------------------------------------------------------- after the base moved

/** Only what is of the change alone, and only when no session is in it. What is left goes with `cleanup`. */
const leaveWorkspaces = Effect.fnUntraced(function*(changes: ReadonlyArray<ChangeName>) {
  const workspaces = yield* Workspaces
  const store = yield* Store
  const files = yield* Files
  yield* Effect.forEach(changes, Effect.fnUntraced(function*(name) {
    // Its product runs in one of these folders, and may take ten seconds to end
    yield* untilStopped(name)
    const change = yield* store.row("change", { name })
    const writers = change !== undefined && isOfTheChange(change.writer) ? [{ address: change.writer, holdsWork: true }] : []
    const all = [...writers, { address: printAddress({ role: "reviewer", change: name }), holdsWork: false }]
    yield* Effect.forEach(all, Effect.fnUntraced(function*({ address, holdsWork }) {
      const folder = workspaces.folderOf(address)
      const working = yield* store.row("session", { address, state: { in: ["starting", "busy", "waiting"] } })
      if (working !== undefined || (yield* files.info(folder)) === undefined) return
      if (holdsWork) yield* workspaces.save(name, folder)
      yield* workspaces.remove(folder)
    }, Effect.catch((error) => Effect.logWarning(`a workspace of ${name} stays: ${error.message}`))), { discard: true })
  }), { discard: true })
})

// ---------------------------------------------------------------- the move of the base

export type Settled =
  /** Goes on with the next one. */
  | { readonly _tag: "Merged"; readonly results: ReadonlyArray<Moved> }
  | { readonly _tag: "Again"; readonly results: readonly [] }
  | { readonly _tag: "Waits"; readonly results: ReadonlyArray<Moved> }

/** For the supervisor and the CTOs. */
const sayWhat = ({ files, unfinished }: InTheWay) => {
  const all = files.join(", ")
  switch (unfinished) {
    case undefined:
      return `these files of the project's folder have changes that nobody committed, and it changes them too: ${all}`
    case "conflict":
      return `the project's folder has conflicts of git that nobody solved: ${all}`
    case "lock":
      return `another git has the project's folder locked, or was cut there: ${all}`
    default:
      return `somebody began a ${unfinished} in the project's folder and did not finish it: ${all}`
  }
}

export const waits = Effect.fnUntraced(function*(changes: ReadonlyArray<ChangeName>, stop: InTheWay) {
  yield* tellInTheWay(changes, stop)
  return {
    _tag: "Waits",
    results: changes.map((change) => ({ change, result: "put-back", text: `${change} waits: ${sayWhat(stop)}` }))
  } satisfies Settled
})

/** What stops this one now, by the folder and not by what git said. */
export const stopOf = Effect.fnUntraced(function*(where: Where, { from, to }: Pick<BaseMove, "from" | "to">) {
  const { base } = yield* (yield* Records).mstackYaml()
  return yield* inTheWay(where, base, from, to)
})

/**
 * Git did not move the base. If it is for what a person has in the folder, they are told, and the intent stays open: the
 * next pass begins with it. If nothing says why, it is a flag, because the queue does not go on.
 */
export const orTold = <A, R>(where: Where, { changes, from, subject, to }: BaseMove, moving: Effect.Effect<A, TreeError, R>) =>
  moving.pipe(
    Effect.catch(Effect.fnUntraced(function*(error: TreeError) {
      if (error._tag === "Refused" && error.rule === "commit-moved") return yield* error
      const stop = yield* stopOf(where, { from, to })
      // Files with changes say nothing now: git may have written them before it stopped
      if (stop?.unfinished !== undefined) return yield* waits(changes, stop)
      if (error._tag === "GitRefused") {
        yield* raiseFlag(yield* Store, {
          facts: factsOf("refused", subject, error.message),
          subject,
          text: `Git does not move the base from ${from} to ${to}, so ${changes.join(", ")} and all that comes ` +
            `after it in the merge queue wait. It says:\n\n${error.stderr}\n\nEach pass tries it again.`
        })
      }
      return yield* error
    }))
  )

/** What follows from what git answered. */
export const settle = Effect.fnUntraced(function*(where: Where, intent: IntentRow["id"], publishing: Publishing, published: Published) {
  const store = yield* Store
  switch (published._tag) {
    case "Moved": {
      yield* finish(where, intent, publishing)
      return {
        _tag: "Merged",
        results: publishing.members.map(({ change, link }) => ({
          change,
          result: "merged",
          commit: link,
          text: `${change} is merged at ${link.slice(0, 8)}`
        }))
      } satisfies Settled
    }
    case "BaseMoved":
      yield* putBack(publishing.batch, intent)
      return { _tag: "Again", results: [] } satisfies Settled
    case "InTheWay":
      // The batch stays in `publishing`, and the next pass begins with it
      yield* store.transaction((tx) => tx.settle(intent))
      return yield* waits(moveOf(publishing).changes, (yield* stopOf(where, publishing)) ?? { files: published.files })
  }
})

export const publish = Effect.fnUntraced(function*(where: Where, publishing: Publishing) {
  const tree = yield* Tree
  // Asked first, so that a batch that waits for a person writes nothing each time that it is tried
  const stop = yield* stopOf(where, publishing)
  if (stop !== undefined) {
    yield* (yield* Store).transaction((tx) => tx.update("batch", { id: publishing.batch }, { state: "publishing" }))
    return yield* waits(moveOf(publishing).changes, stop)
  }
  yield* freeOfLocks(where, (yield* (yield* Records).mstackYaml()).base, publishing.from, publishing.to)
  return yield* Effect.uninterruptible(Effect.gen(function*() {
    const intent = yield* intend(publishing)
    const approved = yield* beforeAdvance(publishing)
    const published = yield* orTold(where, moveOf(publishing), tree.publish(publishing.from, publishing.to, approved)).pipe(
      Effect.catchIf((error) => error._tag === "Refused" && error.rule === "commit-moved", () =>
        Effect.as(putBack(publishing.batch, intent), { _tag: "Again", results: [] } satisfies Settled))
    )
    if (published._tag === "Again") return published
    return published._tag === "Waits" ? published : yield* settle(where, intent, publishing, published)
  })).pipe(
    Effect.catchIf((error) => error._tag === "Refused" && error.rule === "commit-moved", () =>
      Effect.as(putBack(publishing.batch), { _tag: "Again", results: [] } satisfies Settled)),
    Effect.tap(merged)
  )
})

export const merged = (settled: Settled) =>
  settled._tag === "Merged" ? leaveWorkspaces(settled.results.map(({ change }) => change)) : Effect.void

/** Git was cut while it wrote, and since then somebody changed the same files. Nothing is touched. */
export const halfway = Effect.fnUntraced(function*(where: Where, { changes, subject, to }: BaseMove, files: ReadonlyArray<string>) {
  yield* raiseFlag(yield* Store, {
    facts: factsOf("halfway", subject, ...files),
    subject,
    text: `The merge of ${changes.join(", ")} was cut while git wrote in the project's folder, and since then somebody changed ` +
      `files that it changes too. Nothing was touched. These are neither the old ones nor the new ones:\n` +
      `${files.map((path) => `- ${path}`).join("\n")}\n\n` +
      `The base is at ${yield* (yield* Tree).base}, and what was going in is ${to}. When each of these files is as it is in one of the two, the queue goes on by itself.`
  })
  return yield* new Unavailable({
    needs: where.project,
    says: `a merge was left halfway in the project's folder, and these files are not of it: ${files.join(", ")}`
  })
})
