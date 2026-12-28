import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Address } from "../../src/core/schema/address.ts"
import { AccountId, ChangeName } from "../../src/core/schema/ids.ts"
import { readMessageBody } from "../../src/core/schema/message-text.ts"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { MachineStore, Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { gate, makeModelServer, say } from "../support/model-server/index.ts"
import { defaultProject, makeWorld, outsideTemporary } from "../support/world.ts"
import type { ScriptedSession, Step, Turn } from "../support/model-server/index.ts"
import type { WorldOptions } from "../support/world.ts"
import { confirm, confirmInSilence, ctosOf, first, recordsOf, resultsOf, second, waitUntilClosed, waitUntilMerged, withAnotherPrompt, workersOf } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

// From a request to the base, with nobody in between: the real dsh, git, SQLite and sandbox. Only the model is a script.

/** A project with two requests that the owner is going to confirm, and a model that knows what to do with them. */
const begin = Effect.fnUntraced(function*(project: WorldOptions["project"] = {}, mstackYaml: WorldOptions["mstackYaml"] = {}) {
  const world = yield* makeWorld({ inside: outsideTemporary, project, mstackYaml, records: { ...recordsOf(first), ...recordsOf(second) } })
  const outside = join(world.project, "outside.txt")
  const model = yield* makeModelServer({
    sessions: [
      ...ctosOf([first, second]),
      ...workersOf(first, outside),
      ...workersOf(second, outside)
    ]
  })
  return { world, outside, model }
})

const sessionsOf = [first, second].flatMap(({ change }) => [`writer/${change}`, `reviewer/${change}`])

it.live("a request ends in the base with nobody touching it, twice in a row", () =>
  Effect.gen(function*() {
    const { model, outside, world } = yield* begin()
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url)

      for (const one of [first, second]) {
        const { change, file, item } = one
        const name = ChangeName.make(change)
        yield* confirm(world, one)
        yield* dsh.unlessItEnds(waitUntilMerged(one))

        // The base has it, in the project's folder too, in a merge whose second parent is what was reviewed
        expect(existsSync(join(world.project, file))).toBe(true)
        const [submission] = yield* store.rows("submission", { change: name })
        expect(yield* world.git("rev-parse", "main^2")).toBe(submission?.commit)
        const message = yield* world.git("log", "-1", "--format=%B", "main")
        expect(message).toContain(`Mstack-Change: ${change}`)
        expect(message).toContain(`Mstack-Item: ${item}`)
        expect(message).toContain(`Mstack-Reviewed-Commit: ${submission?.commit}`)

        // The records say the same
        const record = yield* world.git("show", `mstack/records:changes/${change}.md`)
        expect(record).toContain("outcome: merged")
        expect(record).toContain("### 1, ")
        expect(record).toMatch(/### Round 1, .*: pass/)
        expect(yield* world.git("show", `mstack/records:backlog/${item}.md`)).toContain("state: done")

        // The merge asked for the tree that the full checks had already seen, so each suite ran once
        const checks = yield* store.rows("check_result")
        expect(checks.filter(({ tree_key }) => tree_key === submission?.quick_key || tree_key === submission?.full_key).map(({ attempt, state }) => [attempt, state]))
          .toEqual([[1, "passed"], [1, "passed"]])

        // What the writer and the reviewer were refused
        const [denied, stillDenied, tooSoon] = resultsOf(model, `writer/${change}`)
        expect(denied).toMatch(/not permitted|denied/i)
        expect(stillDenied).toMatch(/SANDBOX_ESCALATION_REJECTED|denied|reject/i)
        expect(tooSoon).toContain("no-new-commit")
        const [, given, again] = resultsOf(model, `reviewer/${change}`)
        expect(given).toContain("pass")
        expect(again).toContain("not-your-review")
      }

      // The last item of the milestone is done, and the general CTO closed it
      yield* dsh.unlessItEnds(waitUntilClosed(world, second, true))
      expect(existsSync(outside)).toBe(false)
      expect((yield* store.rows("approval")).map(({ by }) => by)).toEqual(["supervisor", "supervisor"])
      expect(yield* store.rows("outbox", { kind: "happened", address: Address.make("line-cto/web"), wakes: "no" })).toHaveLength(2)
      expect(model.unexpected).toEqual([])
      for (const session of sessionsOf) expect(model.stepsLeft(session)).toBe(0)

      // One conversation of each CTO, and four that ended, each on the model of its role
      const sessions = yield* store.rows("session")
      expect(sessions.map(({ address, model: its }) => `${address} ${its}`).sort()).toEqual([
        "general-cto model-a",
        "line-cto/web model-a",
        ...[first, second].map(({ change }) => `reviewer/${change} model-b`),
        ...[first, second].map(({ change }) => `writer/${change} model-a`)
      ])
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      // The two requests and the milestone each left one pending for the general CTO.
      expect(yield* store.rows("outbox", { kind: "duty" })).toEqual([])
      const said = yield* store.rows("outbox", { kind: "pending", address: Address.make("general-cto") })
      const work = yield* Effect.forEach(said, Effect.fnUntraced(function*({ body_path, body_sha256 }) {
        const text = yield* store.readText({ path: body_path, sha256: body_sha256 })
        return yield* Effect.fromResult(readMessageBody("pending", text))
      }))
      expect(work).toHaveLength(3)
      for (const { request } of [first, second]) expect(work).toContainEqual(expect.objectContaining({ about: `request/${request}` }))
      expect(work).toContainEqual(expect.objectContaining({ about: null, text: expect.stringContaining("milestone m1") }))
      expect(yield* store.rows("outbox", { kind: "duty.escalated", subject: { not: "general-cto" } })).toEqual([])
      expect(yield* dsh.log).not.toContain(" error ")
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("after dsh is killed between two requests, the CTO goes on with the same conversation, and what nobody can look at is said once", () =>
  Effect.gen(function*() {
    // It has pages, and this computer gives no browser and no model that sees
    const { model, world } = yield* begin({}, { product: ["web"] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const processes = yield* Processes
      const before = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* before.unlessItEnds(waitUntilMerged(first))
      yield* processes.endGroup(before, 0)
      yield* before.exitCode

      const after = yield* startDsh(world, model.url)
      yield* confirm(world, second)
      yield* after.unlessItEnds(waitUntilMerged(second))

      // The open of the first one is in what it reads, and it is the same row
      expect(resultsOf(model, "line-cto/web").filter((text) => text.includes(`${first.change} is open`))).not.toEqual([])
      expect(yield* store.rows("session", { role: "general-cto" })).toHaveLength(1)
      expect(yield* store.rows("session", { role: "line-cto" })).toHaveLength(1)
      expect(withAnotherPrompt(model)).toEqual([])
      // Two starts of dsh and six sessions, and one flag for each thing
      const flags = yield* Effect.forEach(yield* store.rows("flag"), ({ text_path, text_sha256 }) => store.readText({ path: text_path, sha256: text_sha256 }))
      expect(flags.filter((text) => text.includes("token of the bus"))).toEqual([])
      const lacking = flags.filter((text) => /browser|pictures|cannot do something/.test(text))
      expect(lacking.map((text) => /^This product needs (.*) to be tried/.exec(text)?.[1] ?? text).toSorted()).toEqual(["a browser", "a model that sees pictures"])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a role that cannot be opened is said to its CTO, and its messages wait", () =>
  Effect.gen(function*() {
    const { model, world } = yield* begin({
      roles: { ...defaultProject.roles, writer: { model: "model-that-is-not-there", effort: "high", pool: "main" } }
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      // After three times, and it is tried again meanwhile
      const { body_path, body_sha256 } = yield* dsh.unlessItEnds(store.waitFor(store.row("outbox", { kind: "flag", address: Address.make("line-cto/web") })))
      expect(yield* store.readText({ path: body_path, sha256: body_sha256 })).toContain("the account main has no model model-that-is-not-there")
      expect(yield* store.rows("session", { role: "writer" })).toEqual([])
      expect(yield* store.rows("inbox", { address: Address.make(`writer/${first.change}`), state: "waiting" })).toHaveLength(1)
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a request whose message was lost is given too, although the CTO got another one", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, records: { ...recordsOf(first), ...recordsOf(second) } })
    const outside = join(world.project, "outside.txt")
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first, second]),
        ...workersOf(first, outside),
        ...workersOf(second, outside)
      ]
    })
    yield* Effect.gen(function*() {
      yield* confirm(world, first)
      yield* confirmInSilence(world, second)
      const dsh = yield* startDsh(world, model.url)
      yield* dsh.unlessItEnds(Effect.andThen(waitUntilMerged(first), waitUntilMerged(second)))
      const store = yield* Store
      const asked = yield* store.rows("outbox", { subject: { in: [first.request, second.request] } })
      const howItWasTold = [first, second].map(({ request }) => asked.find(({ subject }) => subject === request)?.kind)
      expect(howItWasTold).toEqual(["request.confirmed", "duty"])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("dsh is killed while a model is asked, and again in the middle of a check, and the change is merged", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first) })
    const mayEnd = join(world.root, "the checks may end")
    yield* world.commit({ "check.sh": `while [ ! -e "${mayEnd}" ]; do sleep 0.1; done\n` })
    const waiting = gate()
    const [writer, reviewer] = workersOf(first, join(world.project, "outside.txt"))
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first]),
        // Its `submit` did not answer, so what the checks say comes to it as a message
        { ...writer!, turns: [[say("Nobody hears this", { hold: waiting })], ...writer!.turns as ReadonlyArray<Turn>, [say("Good.")]] },
        reviewer!
      ]
    })
    yield* Effect.gen(function*() {
      const files = yield* Files
      const store = yield* Store
      const processes = yield* Processes
      const kill = Effect.fnUntraced(function*(dsh: Effect.Success<ReturnType<typeof startDsh>>) {
        yield* processes.endGroup(dsh, 0)
        yield* dsh.exitCode
      })
      const one = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* one.unlessItEnds(waiting.arrived)
      yield* kill(one)

      const two = yield* startDsh(world, model.url)
      yield* two.unlessItEnds(store.waitFor(store.row("check_result", { suite: "quick", state: "running" })))
      yield* kill(two)
      yield* files.write(mayEnd, "")

      const three = yield* startDsh(world, model.url)
      yield* three.unlessItEnds(waitUntilMerged(first))

      const quick = yield* store.rows("check_result", { suite: "quick" }, { order: ["attempt"] })
      expect(quick.map(({ state }) => state)).toEqual(["interrupted", "passed"])
      // One conversation, that was told each time that something was cut
      expect(yield* store.rows("session", { role: "writer" })).toHaveLength(1)
      expect(withAnotherPrompt(model)).toEqual([])
      const last = model.requestsOf(writer!.name).at(-1)
      expect(last?.conversation.filter(({ kind, text }) => kind === "user" && text.includes("was cut"))).toHaveLength(2)
      const log = yield* three.log
      expect(log).toContain(`the turn of writer/${first.change} was cut`)
      expect(log).toContain("the quick checks of")
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

/** The steps of a session of `workersOf`, with another one in the place of the last, that only says that it is done. */
const endingWith = (session: ScriptedSession, last: Step) => {
  const turns = session.turns as ReadonlyArray<Turn>
  return { ...session, turns: [[...turns.flat().slice(0, -1), last]] as ReadonlyArray<Turn> }
}

/** What each role of the change was opened for was done once: nobody was opened again, and nothing waits for them. */
const eachDidItOnce = Effect.gen(function*() {
  const store = yield* Store
  const sessions = yield* store.rows("session", { change: ChangeName.make(first.change) })
  expect(sessions.map(({ address, state }) => [address, state]).sort()).toEqual([
    [`reviewer/${first.change}`, "ended"],
    [`writer/${first.change}`, "ended"]
  ])
  expect(yield* store.rows("review")).toMatchObject([{ state: "passed" }])
  const inbox = yield* store.rows("inbox", { address: { in: sessions.map(({ address }) => address) }, state: { in: ["waiting", "given"] } })
  expect(inbox).toEqual([])
})

it.live("dsh is killed after a reviewer gave its verdict, and after the change of a writer was merged: nobody starts again", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first) })
    const [writer, reviewer] = workersOf(first, join(world.project, "outside.txt"))
    const verdictIsGiven = gate()
    const mayEnd = join(world.root, "the full checks may end")
    yield* world.commit({ "check.sh": `while [ "$1" = full ] && [ ! -e "${mayEnd}" ]; do sleep 0.1; done\n` })
    const merged = gate()
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first]),
        // It is told again, because its change goes on, and it is still answering when that ends
        { ...writer!, turns: [...endingWith(writer!, say("Nobody hears this", { hold: gate() })).turns, [say("Nor this", { hold: merged })]] },
        endingWith(reviewer!, say("Nor this", { hold: verdictIsGiven }))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const processes = yield* Processes
      const kill = Effect.fnUntraced(function*(dsh: Effect.Success<ReturnType<typeof startDsh>>) {
        yield* processes.endGroup(dsh, 0)
        yield* dsh.exitCode
      })
      // The writer, the reviewer and the CTO are in a turn at once, and an account begins with one place
      yield* (yield* MachineStore).transaction((tx) =>
        tx.put("account_state", { account: AccountId.make("main"), state: "open", places: 3, resets_at: null, next_try_at: null, seen_at: null, ask_at: null }))
      const one = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* one.unlessItEnds(verdictIsGiven.arrived)
      expect(yield* store.rows("approval")).toEqual([])
      yield* kill(one)

      const two = yield* startDsh(world, model.url)
      const isMerged = Effect.gen(function*() {
        const change = yield* store.row("change", { name: ChangeName.make(first.change), state: "merged" })
        const cto = yield* store.row("session", { role: "line-cto", state: "idle" })
        return cto === undefined ? undefined : change
      })
      yield* two.unlessItEnds(merged.arrived)
      yield* (yield* Files).write(mayEnd, "")
      yield* two.unlessItEnds(store.waitFor(isMerged))
      yield* kill(two)

      const three = yield* startDsh(world, model.url)
      yield* three.unlessItEnds(waitUntilMerged(first))
      yield* eachDidItOnce
      expect(yield* three.log).toContain(`the turn of writer/${first.change} was cut`)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a reviewer whose last answer was refused is closed, and there is no other one", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first) })
    const [writer, reviewer] = workersOf(first, join(world.project, "outside.txt"))
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first]),
        writer!,
        endingWith(reviewer!, { _tag: "Refusal", status: 400, code: "invalid_request_error", message: "Not now" })
      ]
    })
    yield* Effect.gen(function*() {
      const dsh = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* dsh.unlessItEnds(waitUntilMerged(first))
      yield* eachDidItOnce
      expect(yield* dsh.log).toContain("ended as Failed")
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a turn that the model refused is given again", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first) })
    const [writer, reviewer] = workersOf(first, join(world.project, "outside.txt"))
    const refused = { _tag: "Refusal", status: 400, code: "invalid_request_error", message: "Not now" } as const
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first]),
        { ...writer!, turns: [[refused], ...writer!.turns as ReadonlyArray<Turn>] },
        reviewer!
      ]
    })
    yield* Effect.gen(function*() {
      const dsh = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* dsh.unlessItEnds(waitUntilMerged(first))
      expect(yield* dsh.log).toContain("ended as Failed")
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)
