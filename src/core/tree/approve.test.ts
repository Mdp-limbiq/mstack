import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { change, opens, session, works } from "../accounts/fixtures/team.ts"
import { base, facturas, reviewed, submitted, uuid } from "../guidance/fixtures/facturas.ts"
import { Address } from "../schema/address.ts"
import { Unavailable } from "../schema/errors.ts"
import { BatchId, Commit, Positive, Slug, Time, TreeKey } from "../schema/ids.ts"
import { Git } from "../services/platform.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { layerStages } from "../stages/index.ts"
import { directChange } from "../stages/work/directing.ts"
import { enqueue, enqueueReady, queueNow } from "./approve.ts"
import { beforeAdvance, intend } from "./batch.ts"
import type { Publishing } from "./receipt.ts"

const dates = change("dates", null)
const commit = Commit.make("1".repeat(40))
const full = TreeKey.make("2".repeat(64))
const cto = Address.make("line-cto/web")
const git = Layer.mock(Git)({ mergeBase: () => Effect.succeed(base), changedFiles: () => Effect.succeed([]) })
const team = layerStages.pipe(
  Layer.provideMerge(Layer.mock(Tree)({ base: Effect.succeed(base) })),
  Layer.provideMerge(facturas({ git }))
)

const start = Effect.gen(function*() {
  yield* setClock()
  yield* opens(dates)
  yield* submitted("dates", 1, commit, "Dates", { full })
  yield* works(session("reviewer/dates", { id: uuid(201), state: "ended" }))
})

const checks = Effect.flatMap(Store, (store) => store.transaction((tx) => tx.insert("check_result", {
  tree_key: full, suite: "full", attempt: 1, asked_by: Slug.make("supervisor"), state: "passed",
  started_at: tx.at, ended_at: tx.at, exit_code: 0, log_path: "full.log", seconds: 0
})))
const review = reviewed("dates", 1, "passed")
const direct = directChange({ change: dates.name, text: "Handle the 31st" }, cto, {
  caller: { _tag: "Role", role: "line-cto", address: cto, session: uuid(9) }, requestId: uuid(10)
})

it.effect.each(["review", "checks"])("queues once when %s comes last, even on repeated passes", (last) =>
  Effect.gen(function*() {
    const store = yield* Store
    yield* start
    yield* last === "review" ? checks : review
    yield* enqueueReady
    expect(yield* store.rows("approval")).toEqual([])
    expect(yield* store.rows("flag")).toEqual([])
    const at = yield* pass("1 minute")
    yield* last === "review" ? review : checks
    expect(yield* (yield* Stages).of(dates.name)).toMatchObject({ stage: "approving", owes: null })
    yield* pass("1 minute")
    yield* enqueueReady
    yield* enqueueReady
    expect(yield* store.rows("approval")).toEqual([{ change: dates.name, commit, at, by: "supervisor" }])
    expect(yield* store.rows("event", { kind: "change.approved" })).toMatchObject([{ actor: "supervisor", data: { commit, by: "supervisor" } }])
    expect(yield* store.rows("outbox")).toMatchObject([{ kind: "happened", address: cto, from_address: "supervisor", wakes: "no" }])
    expect(yield* queueNow).toMatchObject([{ since: at, owes: null }])
    yield* direct
    yield* enqueueReady
    expect(yield* queueNow).toEqual([])
    expect(yield* store.rows("approval")).toEqual([])
    expect(yield* (yield* Stages).of(dates.name)).toMatchObject({ stage: "writing", owes: dates.writer })
  }).pipe(Effect.provide(team)))

it.effect.each(["writer", "missing", "wrong reviewer"])("flags the %s session once until another session reviews that commit", (problem) =>
  Effect.gen(function*() {
    yield* start
    yield* checks
    yield* review
    const store = yield* Store
    yield* store.transaction((tx) => problem === "missing" ? tx.remove("session", {}) : tx.update("session", {}, problem === "writer"
      ? { address: dates.writer, role: "writer" }
      : { address: Address.make("reviewer/other") }))
    yield* enqueueReady
    const flags = yield* store.rows("flag")
    expect(flags).toMatchObject([{ state: "open", subject: dates.name, settled_by: null }])
    const [flag] = flags
    const text = yield* store.readText({ path: flag!.text_path, sha256: flag!.text_sha256 })
    expect(text).toContain(problem === "writer" ? "its writer reviewed it" : "no independent reviewer session")
    expect(text).toContain(`Another session must review commit ${commit}`)
    yield* enqueueReady
    expect(yield* store.rows("flag")).toEqual(flags)
    expect(yield* store.rows("outbox")).toMatchObject([{ kind: "flag", address: cto, from_address: "supervisor", subject: dates.name }])
    expect(yield* store.rows("approval")).toEqual([])
    yield* pass("1 minute")
    yield* works(session("reviewer/dates", { id: uuid(202), state: "ended" }))
    yield* reviewed("dates", 2, "passed", {}, 1)
    yield* enqueueReady
    expect(yield* store.rows("approval")).toMatchObject([{ change: dates.name, commit, by: "supervisor" }])
    expect(yield* store.rows("flag")).toEqual([{ ...flag, state: "settled", settled_by: "supervisor" }])
    expect(yield* store.rows("outbox", { kind: "flag" })).toHaveLength(1)
  }).pipe(Effect.provide(team)))

it.effect.each([
  ["submission", "commit-moved"], ["review", "commit-moved"], ["checks", "checks-not-passed"],
  ["writer session", "not-your-own"], ["direction", "given-back"], ["abandon", "commit-moved"]
] as const)("rechecks the %s inside admission", ([what, rule]) =>
  Effect.gen(function*() {
    yield* start
    yield* checks
    yield* review
    const store = yield* Store
    const context = yield* Effect.context<Layer.Success<typeof team>>()
    const move = Effect.gen(function*() {
      switch (what) {
        case "submission": return yield* submitted("dates", 2, "3".repeat(40), "More", { full })
        case "review": return yield* store.transaction((tx) => tx.update("review", {}, { state: "stopped" }))
        case "checks": return yield* store.transaction((tx) => tx.remove("check_result", {}))
        case "writer session": return yield* store.transaction((tx) => tx.update("session", {}, { address: dates.writer, role: "writer" }))
        case "direction": return yield* direct
        case "abandon": return yield* store.transaction((tx) => tx.update("change", {}, { state: "abandoned", ended_at: tx.at }))
      }
    }).pipe(Effect.provide(context), Effect.orDie)
    const original = yield* Git
    const changed = { ...original, changedFiles: () => Effect.as(move, []) }
    expect(yield* Effect.flip(enqueue(dates.name).pipe(Effect.provideService(Git, changed)))).toMatchObject({ rule })
    expect(yield* store.rows("approval")).toEqual([])
    if (rule !== "not-your-own") expect(yield* store.rows("flag")).toEqual([])
    expect(yield* store.rows("outbox", { kind: "happened" })).toEqual([])
  }).pipe(Effect.provide(team)))

it.effect("a cut after the queue row and before its announcement rolls both back", () =>
  Effect.gen(function*() {
    yield* start
    yield* review
    yield* checks
    const store = yield* Store
    const cut = Store.of({
      ...store,
      transaction: (body) => store.transaction((tx) => body({
        ...tx,
        send: () => Effect.gen(function*() {
          expect(yield* tx.rows("approval")).toHaveLength(1)
          return yield* new Unavailable({ needs: "the outbox", says: "cut" })
        })
      }))
    })
    expect(yield* Effect.flip(enqueueReady.pipe(Effect.provideService(Store, cut)))).toMatchObject({ says: "cut" })
    expect(yield* store.rows("approval")).toEqual([])
    expect(yield* store.rows("event", { kind: "change.approved" })).toEqual([])
    yield* enqueueReady
    yield* enqueueReady
    expect(yield* store.rows("approval")).toHaveLength(1)
    expect(yield* store.rows("outbox")).toMatchObject([{ kind: "happened" }])
  }).pipe(Effect.provide(team)))

it.effect("returns old records to the writer once instead of admitting them", () =>
  Effect.gen(function*() {
    yield* start
    yield* checks
    yield* review
    const store = yield* Store
    const changed = { ...yield* Git, changedFiles: () => Effect.succeed([{ status: "A", path: "mstack/state.md" }] as const) }
    yield* enqueueReady.pipe(Effect.provideService(Git, changed))
    yield* enqueueReady
    expect(yield* store.rows("approval")).toEqual([])
    expect(yield* (yield* Stages).of(dates.name)).toMatchObject({ stage: "writing", owes: dates.writer })
    const messages = yield* store.rows("outbox")
    expect(messages).toMatchObject([{ kind: "change.directed", from_address: "supervisor", address: dates.writer }])
    expect(yield* store.readText({ path: messages[0]!.body_path, sha256: messages[0]!.body_sha256 })).toContain("old-records")
  }).pipe(Effect.provide(team)))

it.effect("leaves a 2.0.3 CTO approval in its place without a new announcement", () =>
  Effect.gen(function*() {
    yield* start
    yield* checks
    yield* review
    const store = yield* Store
    const at = yield* pass("1 minute")
    const row = { change: dates.name, commit, at: Time.make(at), by: cto }
    yield* store.transaction((tx) => tx.insert("approval", row))
    yield* pass("1 minute")
    yield* enqueueReady
    expect(yield* queueNow).toMatchObject([{ since: at, owes: null }])
    expect(yield* store.rows("approval")).toEqual([row])
    expect(yield* store.rows("outbox")).toEqual([])
  }).pipe(Effect.provide(team)))

it.effect.each(["direct", "publish"])("withdrawal and publication exclude each other when %s goes first", (first) =>
  Effect.gen(function*() {
    yield* start
    yield* checks
    yield* review
    yield* enqueueReady
    const store = yield* Store
    const batch = BatchId.make("b-0001")
    const change = dates.name
    const submission = Positive.make(1)
    const publishing: Publishing = {
      batch, from: base, to: commit, key: full,
      members: [{ change, item: null, line: dates.line, writer: dates.writer, submission, reviewed: commit, link: commit, rounds: Positive.make(1), approved_by: "supervisor" }]
    }
    yield* store.transaction((tx) => Effect.gen(function*() {
      yield* tx.insert("batch", { id: batch, base_commit: base, tip_commit: commit, tip_tree: commit, state: "checking", at: tx.at })
      yield* tx.insert("batch_member", { batch, position: Positive.make(1), change, submission, link_commit: commit, result: "waiting" })
    }))
    if (first === "direct") {
      yield* direct
      expect(yield* Effect.flip(intend(publishing))).toMatchObject({ rule: "commit-moved" })
      expect(yield* store.rows("intent")).toEqual([])
    } else {
      yield* intend(publishing)
      expect(yield* Effect.flip(direct)).toMatchObject({ rule: "nothing-to-direct" })
      yield* (yield* beforeAdvance(publishing))
      expect(yield* store.rows("direction")).toEqual([])
    }
  }).pipe(Effect.provide(team)))

it.effect("a direction still withdraws the same submission if it entered the queue while the CTO was directing it", () =>
  Effect.gen(function*() {
    yield* start
    yield* checks
    yield* review
    const store = yield* Store
    const context = yield* Effect.context<Layer.Success<typeof team>>()
    const admit = enqueueReady.pipe(Effect.provide(context), Effect.orDie)
    const during = Store.of({ ...store, keepText: (text) => Effect.andThen(admit, store.keepText(text)) })
    yield* direct.pipe(Effect.provideService(Store, during))
    expect(yield* store.rows("outbox", { kind: "happened" })).toHaveLength(1)
    expect(yield* store.rows("approval")).toEqual([])
    expect(yield* (yield* Stages).of(dates.name)).toMatchObject({ stage: "writing", owes: dates.writer })
  }).pipe(Effect.provide(team)))
