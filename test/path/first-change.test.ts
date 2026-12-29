import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Address } from "../../src/core/schema/address.ts"
import { parseYaml } from "../../src/core/schema/codec.ts"
import { ChangeName } from "../../src/core/schema/ids.ts"
import { readMessageBody } from "../../src/core/schema/message-text.ts"
import type { ReviewText } from "../../src/core/schema/records/review.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import type { Computer } from "../live/first-change/computer.ts"
import { steps, tryFirstChange } from "../live/first-change/trial.ts"
import type { Step } from "../live/first-change/trial.ts"
import { makeModelServer } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { buildWith } from "./built.ts"
import { makeGates, teamOf } from "./first-change.ts"
import type { Gates } from "./first-change.ts"
import { account, alreadySignedInto, redirect } from "./signed-in.ts"

const change = ChangeName.make("all-001")
const title = "El programa no dice cuándo vence una factura"
/** Where the commits of a writer get to the project, that has no branch of theirs. */
const delivered = `refs/mstack/changes/${change}`
const pedido = "Quiero saber cuándo vence una factura"

/** What each step has to look like from outside, while the model is held and nothing else can move. */
const looksOf = (gates: Gates, its: Computer): Record<Step, Effect.Effect<void, unknown, Store>> => {
  const { does, git, project } = its
  const status = does(["status"])
  const progress = does(["progress"])
  const board = Effect.flatMap(does(["board"]), (path) => Effect.flatMap(Files, (files) => files.read(path))).pipe(Effect.provide(layerSystem))
  const inbox = its.asks<{ readonly class: string; readonly text: string }>("inbox")
  const submissions = Effect.flatMap(Store, (store) => store.rows("submission", { change }, { order: ["number"] }))
  const reviews = Effect.map(Effect.flatMap(Store, (store) => store.rows("review", { submission: { not: null } }, { order: ["round"] })), (rows) => rows.map(({ round, state }) => `${round} ${state}`))
  /** Kinds of message that were posted in the bus about the change, in order. */
  const posted = Effect.map(Effect.flatMap(Store, (store) => store.rows("outbox", { subject: change }, { order: ["posted_at"] })), (rows) =>
    rows.filter(({ bus_id }) => bus_id !== null).map(({ address, from_address, kind }) => `${kind} ${from_address} ${address}`))
  const record = (kind: string, id: string) => git("show", `mstack/records:${kind}/${id}.md`)

  return {
    ready: Effect.gen(function*() {
      // The supervisor opens the infrastructure CTO at once, for its first state: nothing moves when that turn ended
      const store = yield* Store
      yield* store.waitFor(Effect.map(store.rows("session", { address: Address.make("infrastructure-cto") }), (all) =>
        all.some(({ turn }) => turn > 0) && all.every(({ state }) => state !== "busy" && state !== "starting") ? true : undefined))
      expect(yield* status).toBe("Nothing moves and nothing waits.")
      expect(yield* git("for-each-ref", "refs/mstack")).toBe("")
    }),
    drafted: Effect.gen(function*() {
      expect(yield* status).toMatch(/^request \S+: draft, .*waits for the owner to confirm it/)
      expect(yield* progress).toBe(`En marcha: 0 · Terminado hoy: 0 · Espera por ti: 1 (${pedido})`)
    }),
    confirmed: Effect.gen(function*() {
      yield* gates.take.arrived
      expect(yield* status).toMatch(/^request \S+: confirmed, .*waits for general-cto to take it/)
      expect(yield* progress).toBe(`En marcha: 1 (${pedido}) · Terminado hoy: 0 · Espera por ti: 0`)
      expect(yield* board).toContain(pedido)
      yield* gates.take.open
    }),
    opened: Effect.gen(function*() {
      yield* gates.write.arrived
      const store = yield* Store
      yield* store.waitFor(store.row("outbox", { kind: "decision.answered", address: Address.make("general-cto") }))
      expect(yield* status).toContain(`change ${change}: writing, round 1, next step of writer/${change}`)
      expect(yield* progress).toBe(`En marcha: 1 (${title}) · Terminado hoy: 0 · Espera por ti: 0`)
      expect(yield* git("-C", join(project, ".mstack/workspaces", change), "log", "-1", "--format=%s", `change/${change}`)).toBe("Say how the product is checked and used")
      expect(yield* posted).toEqual([`change.assigned supervisor writer/${change}`])
      yield* gates.write.open
    }),
    "handed over": Effect.gen(function*() {
      yield* gates.review.arrived
      const [first] = yield* submissions
      expect(yield* git("rev-parse", delivered)).toBe(first?.commit)
      expect(yield* git("log", "--format=%s", `main..${delivered}`)).toBe("Say when an invoice is due")
      expect(yield* status).toContain(`change ${change}: reviewing, round 1, next step of reviewer/${change}`)
      expect(yield* reviews).toEqual(["1 running"])
      expect((yield* posted).at(-1)).toBe(`review.requested writer/${change} reviewer/${change}`)
      yield* gates.review.open
    }),
    "review failed": Effect.gen(function*() {
      const store = yield* Store
      // Its two folders are the two sides, and the writer is told what it found
      const review = yield* store.waitFor(store.row("review", { submission: { not: null }, state: "failed" }))
      const { answers, findings } = (yield* Effect.fromResult(parseYaml(yield* store.readText({ path: review.text_path!, sha256: review.text_sha256! })))) as ReviewText
      const attack = answers.find(({ row }) => row === "attack-proof")
      expect(attack?.base).toContain("Uso: node facturas.mjs emitida")
      expect(attack?.branch).toBe("31/01/2026")
      const message = yield* store.waitFor(store.row("outbox", { kind: "review.failed", subject: change }))
      const body = yield* Effect.fromResult(readMessageBody("review.failed", yield* store.readText({ path: message.body_path, sha256: message.body_sha256 })))
      expect(body.findings).toEqual(findings)
      expect(findings).toEqual([{ id: "month", text: expect.stringContaining("`node facturas.mjs vencimiento 15/01/2026 30` says 31/01/2026") }])
      yield* gates.repair.arrived
      expect(yield* reviews).toEqual(["1 failed"])
      expect(yield* status).toContain(`change ${change}: writing, round 2, next step of writer/${change}`)
      expect((yield* posted).at(-1)).toBe(`review.failed reviewer/${change} writer/${change}`)
      expect(yield* git("log", "--format=%s", "--grep=Mstack-Change", "main")).toBe("")
      yield* gates.repair.open
    }),
    queued: Effect.gen(function*() {
      const [first, second, ...more] = yield* submissions
      expect(more).toEqual([])
      expect(yield* git("rev-parse", delivered)).toBe(second?.commit)
      expect(yield* git("log", "-1", "--format=%P", second!.commit)).toBe(first?.commit)
      expect(yield* reviews).toEqual(["1 failed", "2 passed"])
      const store = yield* Store
      expect(yield* store.rows("approval", { change })).toMatchObject([{ by: "supervisor", commit: second!.commit }])
      expect(yield* store.rows("outbox", { kind: "happened", subject: change })).toMatchObject([{ from_address: "supervisor", address: "line-cto/all", wakes: "no" }])
    }),
    merged: Effect.gen(function*() {
      yield* gates.finish.arrived
      const last = (yield* submissions).at(-1)!
      expect(yield* git("log", "--format=%s", "--grep=Mstack-Change", "main")).toBe(`Merge ${change}`)
      expect(yield* git("merge-base", "--is-ancestor", last.commit, "main")).toBe("")
      expect(yield* git("show", "main:src/fechas.mjs")).not.toContain("Math.min")
      expect(yield* record("backlog", "ALL-001")).toContain("state: done")
      expect(yield* status).toMatch(/^request \S+: taken, .*1 of 1 items done/)
      expect(yield* progress).toBe(`En marcha: 1 (${pedido}) · Terminado hoy: 1 · Espera por ti: 0`)
      expect(yield* posted).toContain(`happened supervisor line-cto/all`)
      expect(yield* posted).toContain(`change.merged supervisor line-cto/all`)
      yield* gates.finish.open
    }),
    told: Effect.gen(function*() {
      const [done] = (yield* inbox).filter((one) => one.class === "request-done")
      expect(done?.text).toContain("vencimiento 15/01/2026 30 prints 14/02/2026")
      expect(yield* status).toMatch(/request \S+: done, .*waits for the controller to try it/)
    }),
    accepted: Effect.gen(function*() {
      const store = yield* Store
      const { subject: request } = yield* store.waitFor(store.row("outbox", { kind: "request.done" }))
      expect(yield* record("requests", request)).toContain("state: accepted")
      expect(yield* git("grep", "-h", "words:", "mstack/records", "--", "decisions/")).toContain("La que recomiendas.")
      // The milestone was closed too, and the owner is told
      yield* store.waitFor(store.row("outbox", { kind: "notice", address: Address.make("controller") }))
      expect((yield* inbox).map((one) => one.class)).toEqual(["notice"])
      yield* store.waitFor(Effect.map(store.rows("session", { state: "busy" }), (busy) => busy.length === 0 ? true : undefined))
      expect(yield* status).toBe("Nothing moves and nothing waits.")
      const page = yield* board
      expect(page).toContain(title)
      const left = yield* Effect.flatMap(Files, (files) => files.list(join(project, ".mstack/workspaces"))).pipe(Effect.provide(layerSystem))
      expect(left.filter((name) => name.startsWith(change))).toEqual([])
    })
  }
}

it.live("a request is written, its planted fault is found by the review, it is repaired and merged, and the owner is told, in a real dsh", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, bare: true })
    yield* alreadySignedInto(world.mstackHome)
    // As the home of the trial, that is only for it: git has no name of anybody
    yield* (yield* Files).remove(join(world.home, ".gitconfig"))
    const gates = makeGates()
    const model = yield* makeModelServer({ sessions: teamOf(gates) })
    const servers = { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: model.url }
    const looked: Array<Step> = []
    const printed: Array<string> = []
    const { isGood, lines } = yield* tryFirstChange({
      home: world.home,
      account: account.id,
      model: "gpt-5.6-sol",
      reviewer: "gpt-5.6-terra",
      effort: "medium",
      minutes: 5,
      mstack: yield* buildWith(join(world.root, "mstack"), servers),
      env: { ...world.env, ...servers },
      print: (text) => Effect.sync(() => void printed.push(text)),
      look: (step, its) => Effect.andThen(looksOf(gates, its)[step], Effect.sync(() => void looked.push(step)))
    })
    expect(looked).toEqual(steps)
    expect(lines.filter((line) => line.startsWith("NO "))).toEqual([])
    expect(isGood).toBe(true)
    expect(printed.join("\n")).toContain("yes: the first review found the fault that was planted")
    expect(printed.join("\n")).toContain("el-vencimiento-se-muestra-con: answered, A")
    expect(model.unexpected).toEqual([])
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 400_000)
