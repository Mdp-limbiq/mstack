import { Effect, Option, Stream } from "effect"
import { signedIn } from "../infrastructure/git-host.ts"
import { Unavailable } from "../schema/errors.ts"
import type { BatchMemberRow, BatchRow, IntentRow } from "../schema/tables/index.ts"
import { Jobs } from "../services/host.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { enqueueReady } from "./approve.ts"
import { readOwn, recoverOwn } from "./asked.ts"
import { beforeAdvance, checkLink, giveBack, putBack, suiteOf } from "./batch.ts"
import { build } from "./chain.ts"
import { checksFor } from "./check-yaml.ts"
import { whereNow } from "./folder.ts"
import type { Where } from "./folder.ts"
import { halfway, merged, moveOf, orTold, publish, settle, stopOf, waits } from "./move.ts"
import type { Moved } from "./move.ts"
import { decodePublishing } from "./receipt.ts"
import { noteOutside } from "./tell.ts"
import { goOneByOne, nextTurn } from "./turns.ts"

// One pass of the queue: one batch after another, until nothing that waits can go in.

interface Step {
  readonly results: ReadonlyArray<Moved>
  /** Nothing else can go in now. */
  readonly stops: boolean
}

/** The base goes to the remote of the project, if it has not got it. The change is merged all the same when it cannot. */
const push = Effect.gen(function*() {
  const { git, project } = yield* whereNow
  const { base, merge } = yield* (yield* Records).mstackYaml()
  if (merge.push === "none") return
  const theirs = yield* git.resolve(project, `refs/remotes/${merge.push}/${base}`)
  if (theirs === (yield* (yield* Tree).base)) return
  yield* signedIn(project, merge.push, (env) => git.push(project, merge.push, `refs/heads/${base}:refs/heads/${base}`, env))
}).pipe(Effect.catch((error) => Effect.logWarning(`the base was not pushed, and the next pass tries again: ${error.message}`)))

const pushApart = Effect.gen(function*() {
  const jobs = Option.getOrUndefined(yield* Effect.serviceOption(Jobs))
  if (jobs === undefined) return yield* push
  // dsh may have no room for one more job, and the base moved already
  yield* jobs.start("push", Effect.provideContext(push, yield* Effect.context<Effect.Services<typeof push>>())).pipe(
    Effect.catchTag("Unavailable", () => push)
  )
})

// ---------------------------------------------------------------- what a pass that was cut left

/** The end of a `publish` that was cut. The supervisor calls it when it starts, and each pass before anything else. */
export const recoverPublish = Effect.fnUntraced(function*(intent: IntentRow) {
  const where = yield* whereNow
  const own = readOwn(intent)
  if (own !== undefined) return yield* recoverOwn(where, intent, own)
  const publishing = yield* decodePublishing(intent)
  const move = moveOf(publishing)
  const approved = yield* beforeAdvance(publishing)
  const published = yield* orTold(where, move, (yield* Tree).finishPublish(move.from, move.to, approved))
  if (published._tag === "Waits") return published
  if (published._tag === "Halfway") return yield* halfway(where, move, published.files)
  return yield* Effect.tap(settle(where, intent.id, publishing, published), merged)
})

/** Whether a batch that waits for a person can go on waiting: nothing of what it holds changed. */
const stillWaits = Effect.fnUntraced(function*(where: Where, batch: BatchRow, members: ReadonlyArray<BatchMemberRow>) {
  if (batch.state !== "publishing" || batch.tip_commit === null || batch.base_commit !== (yield* (yield* Tree).base)) return undefined
  const stages = yield* Stages
  for (const { change, submission } of members) {
    const now = yield* stages.of(change)
    if (now.stage !== "queued" || now.facts.last?.number !== submission) return undefined
  }
  return yield* stopOf(where, { from: batch.base_commit, to: batch.tip_commit })
})

/** A batch with no intent did not reach the base. It is made again, and the checks that passed do not run again. */
const recover = Effect.fnUntraced(function*(where: Where) {
  const store = yield* Store
  const results: Array<Moved> = []
  for (const intent of yield* store.rows("intent", { kind: "publish", done_at: null }, { order: ["at"] })) {
    const settled = yield* recoverPublish(intent)
    results.push(...settled.results)
    if (settled._tag === "Waits") return { results, stops: true } satisfies Step
  }
  for (const batch of yield* store.rows("batch", { state: { in: ["building", "checking", "publishing"] } }, { order: ["at"] })) {
    const members = yield* store.rows("batch_member", { batch: batch.id, result: "waiting" }, { order: ["position"] })
    const stop = yield* stillWaits(where, batch, members)
    if (stop !== undefined) {
      const waiting = yield* waits(members.map(({ change }) => change), stop)
      return { results: [...results, ...waiting.results], stops: true } satisfies Step
    }
    yield* putBack(batch.id)
  }
  return { results, stops: false } satisfies Step
})

// ---------------------------------------------------------------- a pass

/**
 * One batch of the queue: all of it in, or each of its changes alone after it. When the base moves in the middle, it starts
 * again with the first ones.
 */
const step = Effect.fnUntraced(function*(where: Where) {
  const results: Array<Moved> = []
  while (true) {
    yield* noteOutside(where, yield* (yield* Tree).base)
    const turn = yield* nextTurn
    if (turn.length === 0) return { results, stops: true } satisfies Step
    const built = yield* build(where, turn)
    if (built === undefined) continue
    results.push(...built.conflicts.map(({ change, files }) => ({
      change,
      result: "conflict" as const,
      text: `${change} goes back to its writer: it does not merge with the base of now, in ${files.join(", ")}`
    })))
    if (built.chain === undefined) return { results, stops: false } satisfies Step
    const { publishing } = built.chain
    const members = publishing.members.map(({ reviewed }) => reviewed)
    const { yaml } = yield* checksFor({ ...where, records: yield* Records }, publishing.to, { members })
    const suite = yield* suiteOf(where, yaml, built.chain)
    const checked = yield* checkLink(publishing.to, suite, members)
    if (!checked.passed) {
      const [change, ...others] = moveOf(publishing).changes
      if (others.length > 0) {
        yield* goOneByOne(publishing.batch, moveOf(publishing).changes)
        return { results, stops: false } satisfies Step
      }
      yield* giveBack(publishing.batch, change!)
      const text = `${change} goes back to its writer: merged with the base of now, its ${suite} checks fail\n${checked.says}`
      return { results: [...results, { change: change!, result: "failed", text }], stops: false } satisfies Step
    }
    const settled = yield* publish(where, { ...publishing, key: checked.key })
    if (settled._tag !== "Again") return { results: [...results, ...settled.results], stops: settled._tag === "Waits" } satisfies Step
  }
})

/** One pass, that nobody else runs meanwhile. What goes in is given as it goes. */
export const pass = Stream.unwrap(Effect.gen(function*() {
  const where = yield* whereNow
  yield* (yield* Records).mstackYaml()
  yield* (yield* Store).lease("merge", "1 minute").pipe(
    Effect.catchTag("LeaseTaken", ({ holder }) => Effect.fail(new Unavailable({ needs: "the merge queue", says: `${holder} is running a pass` })))
  )
  yield* enqueueReady
  return Stream.unfold("begins" as "begins" | "goes on" | "ends", (at) => at === "ends" ? Effect.undefined : Effect.gen(function*() {
    const { results, stops } = at === "begins" ? yield* recover(where) : yield* step(where)
    return [results, stops ? "ends" : "goes on"] as const
  })).pipe(Stream.flatMap(Stream.fromIterable))
})).pipe(Stream.concat(Stream.fromEffectDrain(pushApart)))
