import { Effect, Option } from "effect"
import type { Caller } from "../core/program/caller.ts"
import { check } from "../core/program/contracts/check.ts"
import { program } from "../core/program/contract.ts"
import { Misused, Unavailable } from "../core/schema/errors.ts"
import { Text } from "../core/schema/ids.ts"
import type { Suite } from "../core/schema/ids.ts"
import { Jobs } from "../core/services/host.ts"
import { Records } from "../core/services/records.ts"
import { Store } from "../core/services/store.ts"
import { Checks, Sandbox, Tree } from "../core/services/tree.ts"
import type { Checked, CheckOrder, CheckYaml } from "../core/services/tree.ts"
import { askApart, commitToCheck, conflictWithBase, longestWait } from "../core/tree/ask.ts"
import { checksFor } from "../core/tree/check-yaml.ts"
import { failuresInARow } from "../core/tree/index.ts"
import { whereNow } from "../core/tree/folder.ts"
import { layerQueue } from "../core/tree/layer.ts"

type Output = (typeof check)["forms"]["only"]["output"]["Type"]

const askedBy = (caller: Caller): string =>
  caller._tag === "Role" ? caller.address : caller._tag === "Supervisor" ? "supervisor" : caller._tag === "Controller" ? "controller" : "owner"

const suiteFor = Effect.fnUntraced(function*(given: Suite | undefined, { yaml: { checks } }: CheckYaml) {
  if (given === "quick" && checks.quick === undefined) {
    return yield* new Misused({ says: "mstack.yaml has no quick checks. Leave out `--suite`, or say `--suite full`" })
  }
  return given ?? (checks.quick === undefined ? "full" : "quick")
})

/** Whether the answer is there already, so that nobody has to wait for it. */
const isKnown = Effect.fnUntraced(function*({ again, commit, suite }: CheckOrder, selected: CheckYaml) {
  const tree = yield* Tree
  const merged = suite === "full" ? yield* tree.withBase(commit) : undefined
  if (merged?._tag === "Conflict") return true
  if (again === true) return false
  const last = yield* (yield* Checks).last(yield* tree.key(merged?.tree ?? commit, suite, selected), suite)
  return last?.state === "passed"
})

const outputOf = Effect.fnUntraced(function*({ commit, suite, own }: CheckOrder, checked: Checked, caller: Caller) {
  if (checked._tag === "Conflict") return yield* conflictWithBase(checked)
  const { before, key, row, tail } = checked
  const passed = row.state === "passed"
  const day = (row.ended_at ?? row.started_at)
  const failures = passed || caller._tag !== "Role" ? 0 : yield* failuresInARow(yield* Store, row.asked_by, suite)
  const hasSandbox = Option.isSome(yield* Effect.serviceOption(Sandbox))
  return {
    commit,
    suite,
    state: passed ? "passed" : "failed",
    tree_key: key,
    ...(row.seconds === null ? {} : { seconds: row.seconds }),
    ...(before ? { passed_at: day } : {}),
    ...(tail === undefined || tail.trim() === "" ? {} : { tail: Text.make(tail) }),
    ...(row.log_path === null ? {} : { log: row.log_path }),
    lines: [
      before
        ? `The ${suite} checks passed on this same tree at ${day}. Nothing ran`
        : `The ${suite} checks ${passed ? "passed" : "failed twice"} in ${Math.round(row.seconds ?? 0)} s`,
      ...(own ? ["This trial does not count for merge", ...(passed ? [`The whole log: ${row.log_path}`] : [])] : []),
      ...(before || hasSandbox ? [] : ["They ran with no sandbox: only dsh gives one"]),
      ...(failures < 2 ? [] : [
        `${failures} different trees of yours failed one after the other. Stop and think: say what you believed, and what shows that it is not so, before you change anything else`
      ])
    ].map((one) => Text.make(one))
  } satisfies Output
})

export default program(check, {
  only: {
    run: Effect.fnUntraced(function*(given, call) {
      const { caller } = call
      const where = yield* whereNow
      const commit = yield* commitToCheck(where, caller, given.commit)
      const own = given.own === true
      const selected = yield* checksFor({ ...where, records: yield* Records }, commit, { own })
      const suite = yield* suiteFor(given.suite, selected)
      const order: CheckOrder = { commit, suite, asked_by: askedBy(caller), own, again: own || given.again === true }
      // The full checks never hold a turn
      const apart = given.detach === true || (caller._tag === "Role" && suite === "full")
      const jobs = Option.getOrUndefined(yield* Effect.serviceOption(Jobs))
      if (jobs === undefined && given.detach === true) {
        return yield* new Misused({ says: "`--detach` is for inside dsh, that can go on with the checks. Leave it out, and wait" })
      }
      if (jobs === undefined && apart) {
        return yield* new Unavailable({ needs: "the jobs of dsh", says: "the full checks of a role run in one" })
      }
      if (jobs === undefined || caller._tag !== "Role" && !apart || (yield* isKnown(order, selected))) {
        return yield* outputOf(order, yield* (yield* Checks).run(order), caller)
      }
      const answer = yield* askApart(jobs, order, call.requestId, !apart)
      if (answer?._tag === "Failed") return yield* answer.error
      if (answer !== undefined) return yield* outputOf(order, answer, caller)
      return {
        commit,
        suite,
        state: "running",
        ...(apart ? {} : { seconds: longestWait }),
        lines: [
          Text.make(`The ${suite} checks ${apart ? "started" : "still run"}. The result comes as a message, so go on with something else or end your turn`)
        ]
      } satisfies Output
    }),
    print: ({ lines, log, tail }) =>
      [...lines, ...(tail === undefined ? [] : ["", tail, ""]), ...(log === undefined || tail === undefined ? [] : [`The whole log: ${log}`])].join("\n"),
    // `seconds` in one that still runs says that somebody waited
    code: ({ seconds, state }) => state === "failed" ? 1 : state === "running" && seconds !== undefined ? 4 : 0
  }
}, layerQueue)
