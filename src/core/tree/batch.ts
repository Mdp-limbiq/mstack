import { Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import type { BatchId, ChangeName, Commit, Suite } from "../schema/ids.ts"
import { dangerOf } from "../schema/records/mstack-yaml.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { isUnder } from "../guidance/patch.ts"
import { filesOf } from "../stages/facts/paths.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import type { ProjectWrites } from "../services/store.ts"
import { Checks } from "../services/tree.ts"
import { announceAll } from "./announce.ts"
import type { Built } from "./chain.ts"
import type { Where } from "./folder.ts"
import { finishPrepared } from "./prepared.ts"
import { encodePublishing } from "./receipt.ts"
import type { Member, Publishing } from "./receipt.ts"
import { endTurn } from "./turns.ts"

// The checks of a batch that is built, and its steps until the base is moved.

const servicesOf = Effect.gen(function*() {
  return { store: yield* Store, stages: yield* Stages }
})

/** The quick ones are enough at the level `experiment`, except for High risk or a danger path. One change that asks for the full ones is enough. */
export const suiteOf = Effect.fnUntraced(function*({ git, project }: Where, yaml: MstackYaml, { changes, publishing }: NonNullable<Built["chain"]>) {
  if (yaml.checks.quick === undefined || changes.some(({ facts }) => facts.level !== "experiment")) return "full" as const
  const danger = dangerOf(yaml)
  if (danger.length === 0) return "quick" as const
  let from = publishing.from
  // Each one by itself: what one adds and a later one takes away is not in the difference of all of them
  for (const { link } of publishing.members) {
    const files = filesOf(yield* git.changedFiles(project, from, link))
    if (files.some((file) => danger.some((path) => isUnder(file, path)))) return "full" as const
    from = link
  }
  return "quick" as const
})

/** The exact tree that would enter, once for all of the batch. If its key passed already, nothing runs. */
export const checkLink = Effect.fnUntraced(function*(commit: Commit, suite: Suite, members: ReadonlyArray<Commit>) {
  const checked = yield* (yield* Checks).run({ commit, suite, asked_by: "supervisor", merged: true, members }).pipe(
    // It is a result, and it is written as one: they failed twice
    Effect.catchIf((error) => error._tag === "Refused" && error.rule === "changed-files", (error) => Effect.succeed({ _tag: "Changed", says: error.message } as const))
  )
  if (checked._tag === "Conflict") {
    // It has no base to be merged with, so this is a fault of who implements `Checks`
    return yield* Effect.die(new Error("the checks of a batch tried to merge it with the base"))
  }
  if (checked._tag === "Changed") return { passed: false, says: checked.says } as const
  return checked.row.state === "passed"
    ? { passed: true, key: checked.key, before: checked.before } as const
    : { passed: false, says: checked.tail ?? "" } as const
})

/** Gives a change that failed alone back to its writer. */
export const giveBack = Effect.fnUntraced(function*(batch: BatchId, change: ChangeName) {
  const ended = [batch]
  yield* announceAll(yield* servicesOf, [change], (tx) =>
    Effect.gen(function*() {
      yield* tx.update("batch_member", { batch, change }, { result: "failed" })
      yield* tx.update("batch", { id: batch }, { state: "failed" })
      yield* endTurn(tx, [change], ended)
      yield* tx.event({ actor: "merge", kind: "batch.failed", subject: batch, data: { batch, changes: [change] } })
    }))
  yield* finishPrepared([], ended)
})

/** The batch is no more and its changes are still in the queue. */
export const putBack = Effect.fnUntraced(function*(batch: BatchId, intent?: IntentRow["id"]) {
  const services = yield* servicesOf
  const members = yield* services.store.rows("batch_member", { batch, result: "waiting" })
  yield* announceAll(services, members.map(({ change }) => change), (tx) =>
    Effect.gen(function*() {
      yield* tx.update("batch_member", { batch, result: "waiting" }, { result: "put_back" })
      yield* tx.update("batch", { id: batch }, { state: "failed" })
      if (intent !== undefined) yield* tx.settle(intent)
    }))
  yield* finishPrepared([], [batch])
})

/** Each change must still be the submission that entered the queue. */
const areApproved = Effect.fnUntraced(function*(tx: ProjectWrites, members: ReadonlyArray<Pick<Member, "change" | "reviewed" | "submission">>) {
  const stages = yield* Stages
  for (const { change, reviewed, submission } of members) {
    const row = yield* tx.row("change", { name: change })
    const newest = yield* tx.row("submission", { change }, { order: ["-number"] })
    const approval = yield* tx.row("approval", { change, commit: reviewed })
    if (row?.state !== "open" || newest?.number !== submission || newest.commit !== reviewed || approval === undefined) {
      return yield* new Refused({
        rule: "commit-moved",
        says: `${change} is no longer what was approved`,
        satisfy: "The latest submission needs its own review and checks"
      })
    }
    const { facts } = yield* stages.of(change, tx)
    if (facts.architectureDue?.length) {
      return yield* new Refused({ rule: "commit-moved", says: `${change} needs an architecture`, satisfy: "Decide it or take the files out of the change" })
    }
    if (facts.reviewResolution?.state === "held") {
      return yield* new Refused({ rule: "commit-moved", says: `${change} is held after review`, satisfy: "Its CTO resolves the hold before the base moves" })
    }
  }
})

export const beforeAdvance = Effect.fnUntraced(function*(publishing: Publishing) {
  const { store, stages } = yield* servicesOf
  return store.transaction((tx) => areApproved(tx, publishing.members).pipe(Effect.provideService(Stages, stages)))
})

/** Looks again at what let each change in, and writes what finishing it needs. From here to the move of the base there is nothing else. */
export const intend = Effect.fnUntraced(function*(publishing: Publishing) {
  const store = yield* Store
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* areApproved(tx, publishing.members)
      yield* tx.update("batch", { id: publishing.batch }, { state: "publishing" })
      return yield* tx.intend({ kind: "publish", subject: publishing.batch, data: encodePublishing(publishing) })
    })
  )
})
