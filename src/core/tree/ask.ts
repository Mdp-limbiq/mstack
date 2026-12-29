import { Deferred, Effect, Option } from "effect"
import type { Caller } from "../program/caller.ts"
import { Address, parseAddress } from "../schema/address.ts"
import { Refused } from "../schema/errors.ts"
import { ChangeName, Commit } from "../schema/ids.ts"
import type { Uuid } from "../schema/ids.ts"
import { Jobs } from "../services/host.ts"
import { Store } from "../services/store.ts"
import { Checks, Tree } from "../services/tree.ts"
import type { Checked, CheckOrder, TreeError } from "../services/tree.ts"
import { Workspaces } from "../services/workspaces.ts"
import type { Where } from "./folder.ts"

// Who asks for a run, about which commit, and how long they wait for it.

type Role = Extract<Caller, { readonly _tag: "Role" }>

/** As long as a tool holds a turn. */
export const longestWait = 600

/** The commits of a change are in the folder of who writes it until somebody takes them. */
const takeMine = Effect.fnUntraced(function*({ address, change, role }: Role) {
  if (change === undefined || role === "reviewer") return undefined
  const workspaces = yield* Workspaces
  return yield* workspaces.take(ChangeName.make(change), workspaces.folderOf(Address.make(address)))
})

/** The commit that was named, or the last one of the change of who asks, or of the base. */
export const commitToCheck = Effect.fnUntraced(function*({ git, project }: Where, caller: Caller, given: Commit | undefined) {
  if (given !== undefined) {
    const find = git.resolve(project, `${given}^{commit}`)
    const found = (yield* find) ?? (caller._tag !== "Role" ? undefined : yield* takeMine(caller).pipe(
      // It has nothing to take, so the commit is not there either
      Effect.catchTag("Refused", () => Effect.undefined),
      Effect.andThen(find)
    ))
    if (found !== undefined) return Commit.make(found)
    return yield* new Refused({
      rule: "no-such-commit",
      says: `the project has no commit ${given}`,
      satisfy: "Give the whole id of one that is committed"
    })
  }
  if (caller._tag === "Role" && caller.change !== undefined) {
    const mine = yield* takeMine(caller)
    if (mine !== undefined) return mine
    const last = yield* (yield* Store).row("submission", { change: ChangeName.make(caller.change) }, { order: ["-number"] })
    if (last !== undefined) return last.commit
  }
  return yield* (yield* Tree).base
})

type Answer = Checked | { readonly _tag: "Failed"; readonly error: TreeError }

export const conflictWithBase = ({ base, files }: { readonly base: string; readonly files: ReadonlyArray<string> }) =>
  new Refused({
    rule: "conflict-with-base",
    says: `it does not merge with the base, at ${base.slice(0, 8)}, in: ${files.join(", ")}`,
    satisfy: "Bring the base in, repair those files, and check that commit"
  })

/**
 * The result as a message, for a role that no longer waits. It comes only one way: when the stage of the change already
 * told it, nothing is sent.
 */
const send = Effect.fnUntraced(function*(to: Address, { commit, suite, own }: CheckOrder, since: number, answer: Answer) {
  const store = yield* Store
  const parts = parseAddress(to)
  const change = "change" in parts ? parts.change : undefined
  const common = { from: "supervisor", to, subject: change ?? commit, ...(change === undefined ? {} : { change }) } as const
  const error = answer._tag === "Failed" ? answer.error : answer._tag === "Conflict" ? conflictWithBase(answer) : undefined
  const passed = answer._tag === "Ended" && answer.row.state === "passed"
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const kinds = passed ? ["checks.passed" as const] : ["checks.failed" as const, "merge.conflict" as const]
      const said = own ? [] : yield* tx.rows("event", { kind: { in: kinds }, subject: common.subject })
      for (const { data, seq } of said) {
        if (seq <= since) continue
        const { message } = data as { readonly message?: Uuid }
        if (message !== undefined && (yield* tx.row("outbox", { message, address: to })) !== undefined) return
      }
      if (passed) {
        const line = own
          ? `The ${suite} trial passed. It does not count for merge. The whole log: ${answer.row.log_path}`
          : `The ${suite} checks of ${commit.slice(0, 8)} passed in ${Math.round(answer.row.seconds ?? 0)} s`
        yield* tx.send({ kind: "checks.passed", ...common, body: { commit, suite, line } })
        return
      }
      const ended = answer._tag === "Ended" ? answer : undefined
      yield* tx.send({
        kind: "checks.failed",
        ...common,
        body: { commit, suite, tail: (own ? "Trial only. " : "") + (ended?.tail ?? error?.message ?? ""), log: ended?.row.log_path ?? "it did not run" }
      })
    })
  )
})

const run = (order: CheckOrder): Effect.Effect<Answer, never, Checks> =>
  Effect.flatMap(Checks, (checks) => checks.run(order)).pipe(
    Effect.catch((error) => Effect.succeed({ _tag: "Failed", error } as const))
  )

/** A run of its own, that goes on when who asked is gone. Undefined: they did not wait for it, and it comes as a message. */
export const askApart = Effect.fnUntraced(function*(jobs: Jobs["Service"], order: CheckOrder, id: Uuid, wait: boolean) {
  const store = yield* Store
  const context = yield* Effect.context<Checks>()
  const since = (yield* store.row("event", {}, { order: ["-seq"] }))?.seq ?? 0
  const done = yield* Deferred.make<Answer>()
  // Which of the two gives the result. Nothing else runs between looking at it and changing it
  const waiting = { now: wait }
  const to = order.asked_by === "supervisor" || order.asked_by === "owner" ? undefined : Address.make(order.asked_by)
  yield* jobs.start(
    `check ${order.suite} ${order.commit.slice(0, 8)} ${id.slice(0, 8)}`,
    run(order).pipe(
      Effect.tap((answer) => Deferred.succeed(done, answer)),
      Effect.flatMap((answer) => waiting.now || to === undefined ? Effect.void : send(to, order, since, answer)),
      Effect.provideContext(context),
      Effect.provideService(Store, store)
    )
  )
  if (!wait) return undefined
  const answer = yield* Effect.timeoutOption(Deferred.await(done), `${longestWait} seconds`)
  if (Option.isSome(answer)) return answer.value
  return yield* Effect.flatMap(Deferred.isDone(done), (isDone) => {
    if (isDone) return Deferred.await(done)
    waiting.now = false
    return Effect.undefined
  })
})
