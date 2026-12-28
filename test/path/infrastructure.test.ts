import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { ownerSaid, stageText, targetText } from "../../src/core/architectures/fixtures/method.ts"
import { written } from "../../src/core/architectures/fixtures/programs.ts"
import { eventId, tellEvent } from "../../src/core/infrastructure/events.ts"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Address } from "../../src/core/schema/address.ts"
import { printYaml } from "../../src/core/schema/codec.ts"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { defaultProject, infrastructureState } from "../support/world.ts"
import { resultsOf } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, roleIn, wasTold, worldOf } from "./team.ts"

// The infrastructure CTO in the real dsh, with its prompt, its duty and its programs. The model is a script that follows the
// steps of the prompt, and what comes from production is made up.

const infra = Address.make("infrastructure-cto")
const product = { entry: "product" }
const role = (turns: (request: ModelRequest) => Step) => roleIn("infrastructure-cto", "infrastructure-cto", "", turns)
type World = Effect.Success<ReturnType<typeof worldOf>>

/** What it is told of when it wakes, once each. */
const eventsIn = ({ conversation }: ModelRequest) =>
  [...new Set(conversation.flatMap(({ kind, text }) => kind === "user" ? [...text.matchAll(/the event `?([0-9a-f-]{36})/g)].map(([, id]) => id!) : []))]
const puts = (rev: number, events: ReadonlyArray<string>, more: object = {}) =>
  call("record_put", { kind: "infrastructure-state", rev, record: infrastructureState({ answered: events.map((event) => ({ event, did: "Revoked, and the log was read" })), ...more }) })
const report = (rev: number, header: object) =>
  call("record_put", { kind: "infrastructure-state", rev, record: `---\n${printYaml({ format: "2.0", ...header })}---\nThe database is running.\n` })
const revIn = ({ system }: ModelRequest) => Number(/- State:[^]*?\nrev: (\d+)/.exec(system)?.[1] ?? 0)

const stateOf = (world: World) => world.git("show", "mstack/records:infrastructure/state.md")
const isQuiet = Effect.gen(function*() {
  const store = yield* Store
  const open = yield* store.rows("infra_event", { answered_at: null })
  const waiting = yield* store.row("inbox", { address: infra, state: { in: ["waiting", "given"] } })
  return open.length === 0 && waiting === undefined && (yield* store.row("session", { address: infra, state: { not: "ended" } })) === undefined
})
/** So many sessions of it began, and the last one ended with nothing left. */
const wakes = (many: number) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.gen(function*() {
      const all = yield* store.rows("session", { address: infra }, { order: ["last_seen_at"] })
      return all.length >= many && (yield* isQuiet) ? all : undefined
    })))

it.live("the first wake writes its state, and the next one gets ten events and a reminder for the one left open", () =>
  Effect.gen(function*() {
    const promised = "Tell the general CTO which provider costs less"
    const world = yield* worldOf({ project: { roles: defaultProject.roles }, records: { "infrastructure/state.md": null } })
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        role((request) => {
          const events = eventsIn(request)
          const written = didWell(request, "record_put")
          if (events.length === 0) return written > 0 ? say("It is written.") : report(0, { promised })
          if (written === 0) return report(1, { answered: events.slice(1) })
          if (written === 2) return say("All of them have their answer.")
          if (request.conversation.every(({ kind, text }) => kind !== "assistant" || !text.includes("I leave one."))) return say("I leave one.")
          return report(2, { answered: [events[0]] })
        })
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, product)
      yield* dsh.unlessItEnds(wakes(1))
      expect(yield* stateOf(world)).toContain(promised)
      expect(yield* world.git("ls-tree", "-r", "--name-only", "mstack/records", "architecture/")).toBe("")

      yield* store.transaction((tx) =>
        Effect.forEach(Array.from({ length: 10 }, (_, at) => at), (at) =>
          tellEvent(tx, { kind: "leak.detected", id: eventId("leak.detected", "unknown", { at }), subject: "unknown", facts: { where: [`The line ${at} of a log`] } }), { discard: true }))
      const [first, second, ...others] = yield* dsh.unlessItEnds(wakes(2))
      expect(others).toEqual([])
      expect(second!.id).not.toBe(first!.id)
      const own = model.requestsOf("infrastructure-cto").filter((request) => eventsIn(request).length > 0)
      expect(eventsIn(own[0]!)).toHaveLength(10)
      // It has nothing of the first conversation, and its record says what it promised there
      expect(own[0]!.system).toContain(promised)
      expect(JSON.stringify(own[0]!.conversation)).not.toContain("It is written.")
      expect(didWell(own.at(-1)!, "record_put")).toBe(2)
      expect(yield* stateOf(world)).toContain(eventsIn(own[0]!)[0])
      expect(yield* store.rows("outbox", { kind: "leak.detected" })).toHaveLength(10)
      expect(yield* store.rows("infra_event", { answered_at: null })).toEqual([])
      expect(yield* store.rows("flag")).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)

it.live("a stage is requested by the line CTO and decided only by infrastructure", () =>
  Effect.gen(function*() {
    const row = { model: "model-a", effort: "high", pool: "main" } as const
    const world = yield* worldOf({
      project: { lines: ["web", "api", "infrastructure"], roles: { ...defaultProject.roles, architect: row, "line-cto": row } },
      records: { ...ownerSaid, "architecture/target.md": targetText({ rev: 1, from: "2026-12-20-target", stage: null }) }
    })
    const stage = `${new Date().toISOString().slice(0, 10)}-launch`
    const holdsStage = gate()
    const asks = { items: [], problem: "What the product needs.", must_hold: [], left_out: "The receipts" }
    const decides = (slug: string, why: string) => call("architecture_decide", { slug, why })
    const tried = ({ conversation }: ModelRequest, tool: string) => conversation.some((one) => one.kind === "call" && one.tool === tool)
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        roleIn("line-cto", "line-cto", "", (request) => {
          if (wasTold(request, "Ask for the stage") && didWell(request, "architecture_ask") === 0) return call("architecture_ask", { ...asks, slug: "launch", kind: "stage", stage: "1-launch" })
          return wasTold(request, "Decide it now") && !tried(request, "architecture_decide") ? decides(stage, "I asked for it") : say("I wait.")
        }),
        role((request) => wasTold(request, `Read architecture ${stage}`) && !tried(request, "architecture_decide")
          ? { ...decides(stage, "It is the least for today"), hold: holdsStage }
          : say("It is done.")),
        roleIn("architect of the stage", "architect", { "architecture.slug": stage }, (request) =>
          didWell(request, "architecture_submit") > 0 ? say("It is handed over.") : call("architecture_submit", { ...written, stage: stageText(1) }))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, product)
      const says = (to: Address, text: string) =>
        store.transaction((tx) => tx.send({ kind: "question", from: Address.make("controller"), to, subject: "launch", body: { text } }))
      const refused = (name: string, rule: string) => dsh.unlessItEnds(store.waitFor(Effect.sync(() => resultsOf(model, name).some((text) => text.includes(rule)) ? true : undefined)))
      const record = (id: string) => world.git("show", `mstack/records:architecture/adr/${id}.md`)
      const isDecided = (id: string) =>
        dsh.unlessItEnds(store.waitFor(Effect.map(Effect.option(record(id)), (one) => one._tag === "Some" && one.value.includes("state: decided") ? one.value : undefined)))

      const web = Address.make("line-cto/web")
      yield* says(web, "Ask for the stage")
      yield* dsh.unlessItEnds(holdsStage.arrived)
      yield* says(web, "Decide it now")
      yield* refused("line-cto", "not-the-decider")
      yield* holdsStage.open
      const text = yield* isDecided(stage)
      for (const line of ["asked_by: line-cto/web", "by: infrastructure-cto", "It is the least for today"]) expect(text).toContain(line)
      expect(yield* store.rows("session", { role: "architect" })).toMatchObject([{ address: `architect/${stage}` }])
      expect(yield* world.git("show", "mstack/records:architecture/target.md")).toContain("stage: 1-launch")
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a store that was lost comes back with the event that nobody answered, and with no other one", () =>
  Effect.gen(function*() {
    const thinks = gate()
    const name = `MSTACK_RECOVERY_TEST_${randomUUID().replaceAll("-", "").toUpperCase()}`
    const inventory = printYaml({
      format: "2.0",
      rev: 1,
      credentials: [{
        name, what: "runtime-secret", environment: "production", created_by: "owner", lives_in: "The store of the provider", used_by: ["api"],
        can: "Read every invoice", rotation: { due: "2026-01-20", how: "runbooks/rotate.md" }, revoke: { by: "owner", how: "The page of the store" }, logged_in: "The log of the store"
      }],
      tools: [],
      test_keys: null
    })
    const world = yield* worldOf({ records: { "infrastructure/credentials.yaml": inventory } })
    let isFirst = true
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        role((request) => {
          if (isFirst) {
            isFirst = false
            return say("I think.", { hold: thinks })
          }
          return didWell(request, "record_put") > 0 ? say("The owner has the step.") : puts(revIn(request), eventsIn(request))
        })
      ]
    })
    const files = yield* Files
    const processes = yield* Processes
    type Running = Effect.Success<ReturnType<typeof startDsh>>
    /** A dsh over the store that is there, or over a new one. */
    const during = <A, E>(look: (dsh: Running) => Effect.Effect<A, E, Store>) =>
      Effect.gen(function*() {
        const dsh = yield* startDsh(world, model.url, undefined, product)
        const its = yield* look(dsh)
        yield* processes.endGroup(dsh, 0)
        yield* dsh.exitCode
        return its
      }).pipe(Effect.scoped, Effect.provide(layerStoresOf(world)))
    const loses = Effect.forEach(["state.db", "state.db-wal", "state.db-shm"], (file) => files.remove(join(world.state, file)), { discard: true })
    const events = Effect.flatMap(Store, (store) => store.rows("infra_event"))

    const [before] = yield* during((dsh) => Effect.andThen(dsh.unlessItEnds(thinks.arrived), events))
    expect(before).toMatchObject({ kind: "credential.due", subject: name, answered_at: null })
    yield* thinks.open

    yield* loses
    expect(yield* during((dsh) => Effect.andThen(dsh.unlessItEnds(wakes(1)), events))).toMatchObject([{ id: before!.id, did: "Revoked, and the log was read" }])
    expect(yield* stateOf(world)).toContain(before!.id)

    yield* loses
    yield* during((dsh) =>
      Effect.gen(function*() {
        const store = yield* Store
        expect(yield* dsh.unlessItEnds(store.waitFor(Effect.map(events, (all) => all.length > 0 ? all : undefined)))).toMatchObject([{ id: before!.id, did: "Revoked, and the log was read" }])
        expect(yield* store.rows("outbox", { kind: "credential.due" })).toEqual([])
      }))
    expect(model.unexpected).toEqual([])
  }).pipe(Effect.provide(layerSystem)), 360_000)
