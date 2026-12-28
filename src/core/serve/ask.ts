import { Effect, Option } from "effect"
import type { Caller } from "../program/caller.ts"
import type { serve } from "../program/contracts/serve.ts"
import { Place } from "../program/place.ts"
import { parseAddress } from "../schema/address.ts"
import type { Actor } from "../schema/address.ts"
import { Misused, Refused, TimedOut, Unavailable } from "../schema/errors.ts"
import { Slug, Text } from "../schema/ids.ts"
import type { ChangeName } from "../schema/ids.ts"
import { ctoOfLine } from "../schema/records/project.ts"
import type { ChangeRow, ServeRow } from "../schema/tables/index.ts"
import type { ServeSide } from "../schema/tables/serve.ts"
import { Files, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { settings } from "../settings.ts"
import { noSuchChange } from "../stages/facts/read.ts"
import { tailOf } from "../tree/tail.ts"
import { Ports } from "./ports.ts"
import { serveOf } from "./product-file.ts"
import { cloneOf, hasEnded, isLive, ownFolder } from "./sides.ts"

// What `serve` does: it says what it wants in the table, and waits for the supervisor to do it.

type Form = (typeof serve)["forms"]["only"]
type Output = Form["output"]["Type"]
export interface Given {
  readonly change: ChangeName
  readonly side?: "base" | "branch" | undefined
  readonly stop?: boolean | undefined
}

/** As long as a tool holds a turn, with the wait for a place in it. */
const longest = "10 minutes"

const refuse = (rule: string, says: string, satisfy: string) => new Refused({ rule, says, satisfy })

const actorOf = (caller: Caller): Actor => {
  if (caller._tag === "Role") return caller.address as Actor
  return Slug.make(caller._tag === "Controller" ? "controller" : "owner")
}

/** The general CTO and the owner's side have all of them. A line CTO has its line, and the rest the change of their session. */
const holdChange = Effect.fnUntraced(function*(caller: Caller, { line, name, writer }: ChangeRow) {
  if (caller._tag !== "Role" || caller.role === "general-cto" || caller.change === name || caller.address === writer) return
  const parts = parseAddress(caller.address as never)
  if (parts.role === "line-cto" || parts.role === "infrastructure-cto") {
    const its = ctoOfLine((yield* (yield* Records).get("project")).value.header, line)
    if (its === caller.address) return
    return yield* refuse("not-your-change", `${name} is of the line ${line}`, `Ask ${its}, or the general CTO`)
  }
  return yield* refuse("not-your-change", `${name} is not the change of ${caller.address}`, "Ask for the one that you work on")
})

const sideFor = (caller: Caller, side: Given["side"]) => {
  if (caller._tag === "Role" && caller.role === "reviewer") return Effect.succeed<ServeSide>(side ?? "branch")
  return side === undefined
    ? Effect.succeed<ServeSide>("change")
    : Effect.fail(refuse("side-not-yours", `\`--side ${side}\` is one of the two folders of the reviewer`, "Leave it out: it runs in the clone of the change"))
}

/** With nobody to start it, the wait would be for nothing. A role asks from inside dsh. */
const holdSupervisor = Effect.fnUntraced(function*(caller: Caller) {
  if (caller._tag === "Role") return
  const dsh = yield* (yield* Store).row("service", { name: "dsh" })
  const isThere = dsh?.pid != null && dsh.pid_started_at !== null &&
    (yield* (yield* Processes).isAlive({ pid: dsh.pid, startedAt: dsh.pid_started_at }))
  if (!isThere) return yield* new Unavailable({ needs: "the supervisor", says: "the team is not running here, and it is who starts and ends a product" })
})

const holdCanRun = Effect.fnUntraced(function*(change: ChangeRow, side: ServeSide) {
  if (hasEnded(change)) return yield* refuse("change-ended", `${change.name} is \`${change.state}\``, "Only an open change has a clone where its product runs")
  const clone = yield* cloneOf(change, side)
  if ((yield* (yield* Files).info(clone)) === undefined) {
    return yield* refuse("no-clone", `${change.name} has no folder at ${clone}`, "It has one while somebody works on it")
  }
  yield* serveOf(clone)
})

type Key = Pick<ServeRow, "change" | "side">
const rowOf = (key: Key) => Effect.flatMap(Store, (store) => store.row("serve", key))

const outputOf = Effect.fnUntraced(function*(row: ServeRow, isUp: boolean) {
  const { change, port_base, side } = row
  if (row.commit === null) {
    return yield* refuse("no-clone", `the product of ${change} is not running, and it never did: its folder is not there`, "Nothing is left to end")
  }
  const { path: project } = yield* (yield* Place).project
  const other = isUp && port_base !== null ? yield* (yield* Ports).openAt(port_base) : undefined
  return {
    change,
    side,
    commit: row.commit,
    unsaved: row.unsaved ?? false,
    url: isUp ? `http://127.0.0.1:${port_base}` : null,
    log: row.log_path ?? ownFolder(project, row).log,
    ...(other === undefined ? {} : { warning: Text.make(`It also listens at ${other}, so somebody in the same network can open it. It should listen at 127.0.0.1`) })
  } satisfies Output
})

const didNot = Effect.fnUntraced(function*({ change, end_reason, log_path, state }: ServeRow) {
  if (state === "stopped") {
    return yield* refuse("did-not-answer", `the product of ${change} was stopped: ${end_reason ?? "nobody said why"}`, "Ask for it again if you still need it")
  }
  const files = yield* Files
  const tail = log_path === null || (yield* files.info(log_path)) === undefined ? "" : (yield* tailOf(files, log_path, (yield* settings).kept)).trim()
  const log = log_path === null ? "" : `\n\n${tail === "" ? "It wrote nothing in its log" : tail}\n\nThe whole log: ${log_path}\n`
  return yield* refuse("did-not-answer", `the product of ${change}: ${end_reason ?? "nobody said why"}${log}`, "Repair it, or the `serve` of mstack.yaml in that folder, and ask again")
})

/** It has no `kept`: what it writes is the same for who asks once more, and what it answers is not known until later. */
const start = Effect.fnUntraced(function*(key: Key, by: Actor) {
  const store = yield* Store
  /** One that is ending is let to end, and then it is asked for anew. */
  const want = store.transaction((tx) =>
    Effect.gen(function*() {
      const now = yield* tx.row("serve", key)
      if (now?.state === "stopping") return false
      if (now?.state === "wanted" || now?.state === "starting" || now?.state === "ready") return true
      yield* tx.put("serve", {
        ...key,
        state: "wanted",
        commit: null,
        unsaved: null,
        port_base: now?.port_base ?? null,
        pid: null,
        pid_started_at: null,
        log_path: null,
        asked_by: by,
        asked_at: tx.at,
        ready_at: null,
        ended_at: null,
        end_reason: null
      })
      return true
    })
  )
  yield* Effect.repeat(
    Effect.tap(want, (isWanted) => isWanted ? Effect.void : store.waitFor(Effect.map(rowOf(key), (row) => row?.state === "stopping" ? undefined : true))),
    { until: (isWanted) => isWanted }
  )
  const row = yield* store.waitFor(Effect.map(rowOf(key), (one) => one?.state === "ready" || one?.state === "failed" || one?.state === "stopped" ? one : undefined))
  return row.state === "ready" ? yield* outputOf(row, true) : yield* didNot(row)
})

const stop = Effect.fnUntraced(function*(key: Key, by: Actor) {
  const store = yield* Store
  const its = yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const now = yield* tx.row("serve", key)
      yield* tx.update("serve", { ...key, state: { in: ["wanted", "starting", "ready"] } }, { state: "stopping", end_reason: Text.make(`${by} asked for it`) })
      return now
    })
  )
  if (its === undefined) return yield* new Misused({ says: `the product of ${key.change} is not running, and it was never asked for` })
  // Somebody may ask for it again as soon as it ends, and that row is of another one
  const ended = yield* store.waitFor(Effect.map(rowOf(key), (one) =>
    one?.asked_at !== its.asked_at ? its : one.state === "stopping" ? undefined : one))
  if (ended.commit !== null) return yield* outputOf(ended, false)
  // It ended before it started, and the next one of the same folder says what is there
  const next = yield* store.waitFor(Effect.map(rowOf(key), (one) =>
    one !== undefined && one.commit === null && isLive(one) ? undefined : one ?? ended))
  return yield* outputOf({ ...ended, commit: next.commit, unsaved: next.unsaved }, false)
})

const whenTimeEnds = Effect.fnUntraced(function*(key: Key) {
  const row = yield* rowOf(key)
  const says = row?.state === "wanted"
    ? "it waits for a place: the computer has no memory for it now. It starts when there is one"
    : row?.state === "stopping" ? "it is still ending" : "it is starting, and does not answer yet"
  return yield* new TimedOut({ says: `The product of ${key.change} after ${longest}: ${says}. Ask again later, or end it with \`--stop\`` })
})

export const serveChange = Effect.fnUntraced(function*(given: Given, caller: Caller) {
  const change = yield* (yield* Store).row("change", { name: given.change })
  if (change === undefined) return yield* noSuchChange(given.change)
  if (change.state === "opening") return yield* noSuchChange(given.change, `${given.change} is being opened`)
  yield* holdChange(caller, change)
  const key: Key = { change: change.name, side: yield* sideFor(caller, given.side) }
  if (given.stop !== true) yield* holdCanRun(change, key.side)
  yield* holdSupervisor(caller)
  const by = actorOf(caller)
  const answer = yield* Effect.timeoutOption(given.stop === true ? stop(key, by) : start(key, by), longest)
  return Option.isSome(answer) ? answer.value : yield* whenTimeEnds(key)
})
