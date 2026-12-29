import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Ref, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { pass, setClock } from "../../../test/support/clock.ts"
import { defaultProject, startingRecords } from "../../../test/support/world.ts"
import { deliverRow } from "../../bus/deliver.ts"
import { layerDuties } from "../../core/duties/index.ts"
import { researchFile } from "../../core/guidance/fixtures/facturas.ts"
import { Address } from "../../core/schema/address.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { dutyId, dutyMessageId } from "../../core/schema/duties.ts"
import { sha256 } from "../../core/schema/hash.ts"
import { AccountId, DatedId, Slug, TreeKey, Uuid } from "../../core/schema/ids.ts"
import type { Stage } from "../../core/schema/stages.ts"
import type { OwedNow } from "../../core/services/duties.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { defaults } from "../../core/settings.ts"
import { itemFile } from "../../core/stages/fixtures/team.ts"
import { layerStages } from "../../core/stages/index.ts"
import { AtWork } from "./at-work.ts"
import { closeEnded } from "./close-ended.ts"
import { keepEvent } from "./fibers/turns.ts"
import { announce, arrives, cto, dates, duty, layerUnused, lineCto, openChange, outbox, reviewer, turnEnds, why, world, writer } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { recover } from "./recover.ts"
import { restIfItFails } from "./rest.ts"
import { say } from "./say.ts"

describe("giving a role what waits for it", () => {
  it.effect("opens its session once, and gives in one turn all that waits, also what wakes nobody", () => {
    const { asked, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("the first", "no")
      yield* giveAll
      expect(asked).toEqual([])

      yield* pass("1 second")
      yield* arrives("the second")
      yield* giveAll
      yield* giveAll
      expect(asked).toHaveLength(2)
      expect(asked[0]).toBe("open")
      expect(asked[1]).toMatch(/the first[^]*the second/)
      expect((yield* store.rows("inbox")).map(({ state }) => state)).toEqual(["given", "given"])
      expect(yield* store.row("session", { address: cto })).toMatchObject({ state: "busy", model: "model-a", effort: "high", account: "main" })
    }).pipe(Effect.provide(layer))
  })

  it.effect("the only line CTO waits for a model, then gets its waiting message in its own session", () => {
    const { "line-cto": row, ...roles } = defaultProject.roles
    const files = { ...startingRecords({ roles }), ...itemFile({ milestone: "m1", opens: "cto" }) }
    const { asked, info, layer, said } = world({ opens: true, records: { files } })
    const team = layerDuties.pipe(Layer.provideMerge(layerStages), Layer.provideMerge(Layer.merge(layerUnused, layer)))
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const tasks = yield* giveAll
      expect(tasks).toMatchObject([{ who: lineCto, duty: { kind: "pending" } }])
      const sent = (yield* store.row("outbox", { kind: "pending", message: tasks[0]!.id }))!
      yield* store.transaction((tx) => deliverRow(tx, sent))
      const { failing, rests } = yield* AtWork
      for (let passNumber = 0; passNumber < 3; passNumber++) {
        if (passNumber > 0) yield* pass("10 seconds")
        expect(yield* giveAll).toMatchObject([{ id: sent.message, used: 0, duty: { attempt: 0 } }])
        expect(info).toEqual([expect.stringContaining(lineCto)])
        expect(said).toEqual([])
        expect(failing.giving.has(lineCto)).toBe(false)
        expect(rests.has(lineCto)).toBe(false)
      }
      expect(asked).toEqual([])
      expect(info[0]).toContain("project.yaml has no model for line-cto")
      expect(yield* store.rows("inbox", { address: lineCto })).toMatchObject([{ message: sent.message, state: "waiting", attempts: 0, given_to: null }])
      expect(yield* store.rows("flag")).toEqual([])
      expect(yield* store.rows("outbox", { kind: "flag" })).toEqual([])

      const records = yield* Records
      const { value } = yield* records.get("project")
      const header = { ...value.header, roles: { ...value.header.roles, "line-cto/web": row } }
      yield* records.write({ by: "owner", message: "Give web a model", records: [{ kind: "project", id: "", rev: 1, value: { ...value, header } }] })
      expect((yield* giveAll).filter(({ duty }) => duty.kind === "pending")).toHaveLength(1)
      expect(asked).toEqual(["open", expect.stringContaining("WEB-001")])
      expect(yield* store.rows("session")).toMatchObject([{ address: lineCto, role: "line-cto", effort: "medium", state: "busy" }])
      expect(yield* store.row("inbox", { message: sent.message })).toMatchObject({ state: "given" })

      yield* turnEnds(lineCto, { _tag: "Ended" })
      yield* records.write({ by: "owner", message: "Remove the model", records: [{ kind: "project", id: "", rev: 2, value }] })
      yield* arrives("another item", "yes", { address: lineCto })
      yield* giveAll
      yield* giveAll
      expect(info).toEqual([info[0], info[0]])
      expect(said).toEqual([])
    }).pipe(Effect.provide(team))
  })

  it.effect("a second opinion with no other model still counts as a delivery failure and flags the CTO", () => {
    const id = "2026-12-23-second"
    const address = Address.make(`researcher/${id}`)
    const row = defaultProject.roles["general-cto"]!
    const files = {
      ...startingRecords({ roles: { "general-cto": row, researcher: row } }),
      ...researchFile(id, "Where is it?", { asked_by: cto, model: "other" })
    }
    const { info, layer, said } = world({ opens: true, records: { files } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { failing } = yield* AtWork
      yield* arrives("Look again", "yes", { address })
      for (let times = 1; times <= 3; times++) {
        yield* giveAll
        expect(failing.giving.get(address)?.times).toBe(times)
        expect(yield* store.rows("outbox", { kind: "flag" })).toMatchObject(times < 3 ? [] : [{ address: cto, subject: address }])
        yield* pass("10 seconds")
      }
      expect(info).toEqual([])
      expect(said).toEqual(Array(3).fill(`something of ${address} was not given: ${address}: project.yaml has no other model than the one of ${cto}`))
    }).pipe(Effect.provide(layer))
  })

  it.effect("gives nothing of a request that waits for its own limit, and gives the rest", () => {
    const limited = `---\n${printYaml({
      format: "2.0", rev: 1, state: "taken", items: [], limit_draft: null, evidence: null, tried: null,
      limit: { words: "de noche no", not_between: ["22:00", "08:00"], time_zone: "UTC", until_used_percent: null }
    })}---\n## Pedido\n\nQue salga.\n`
    const subject = "pending/2026-12-23-open"
    const work = { ...duty, id: dutyId({ kind: "pending", subject, address: cto }), kind: "pending" as const, subject, says: "the opening of WEB-001" }
    const waits: { now: "limit" | null } = { now: null }
    const owed = [{ ...work, get waits_for() { return waits.now } }]
    const { asked, layer } = world({ opens: true, owed, records: { files: { [`requests/${duty.subject}.md`]: limited } } })
    return Effect.gen(function*() {
      yield* setClock("2026-12-23T21:59:00.000Z")
      const store = yield* Store
      const message = dutyMessageId({ duty: work.id, revision: work.revision, given: 0, attempt: 0 })
      yield* say({ who: cto, duty: owed[0]!, waits: null, passed: false, used: 0, attempts: defaults.duties.attempts, id: message })
      yield* arrives("Open WEB-001", "yes", { kind: "duty", message })
      yield* setClock("2026-12-23T23:00:00.000Z")
      waits.now = "limit"
      yield* arrives("It is confirmed", "yes", { kind: "request.confirmed", subject: DatedId.make(duty.subject) })
      yield* giveAll
      expect(asked).toEqual([])
      yield* arrives("something else")
      yield* giveAll
      expect(asked).toEqual(["open", expect.stringContaining("something else")])
      expect(asked[1]).not.toMatch(/fechas|WEB-001/)

      yield* turnEnds(cto, { _tag: "Ended" })
      yield* setClock("2026-12-24T08:00:00.000Z")
      waits.now = null
      yield* giveAll
      expect(asked.at(-1)).toMatch(/fechas/)
      expect(asked.at(-1)).toMatch(/WEB-001/)
    }).pipe(Effect.provide(layer))
  })

  it.effect("says why a session does not open, keeps its messages, and rests before it tries again", () => {
    const { asked, layer, said } = world({ opens: false })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("hello")
      yield* Effect.repeat(giveAll, { times: 5 })
      expect(asked).toEqual(["open"])
      expect(said).toEqual([`something of general-cto was not given: ${why.message}`])
      yield* pass("10 seconds")
      yield* giveAll
      expect(asked).toEqual(["open", "open"])
      expect((yield* store.rows("session")).map(({ end_reason, state }) => [state, end_reason])).toEqual([["ended", why.message], ["ended", why.message]])
      expect(yield* store.rows("inbox", { state: "waiting" })).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect("makes a new session for one that dsh cannot open again", () => {
    const { asked, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("hello")
      yield* giveAll
      const [old] = yield* store.rows("session")
      // As after dsh started again: the row is there, and dsh has no such session
      yield* store.transaction((tx) => tx.update("session", { id: old!.id }, { id: Uuid.make(randomUUID()), state: "idle" }))
      yield* arrives("are you there?")
      yield* giveAll
      expect(asked.filter((what) => what === "open" || what === "resume")).toEqual(["open", "resume", "open"])
      expect((yield* store.rows("session", { state: "ended" })).map(({ end_reason }) => end_reason)).toEqual([why.message])
    }).pipe(Effect.provide(layer))
  })

  it.effect("writes once the message of each duty that has none, also when something else waits", () => {
    const other = { ...duty, id: dutyId({ kind: duty.kind, subject: "2026-12-22-totales", address: cto }), subject: "2026-12-22-totales" }
    const { asked, layer } = world({ opens: true, owed: [duty, other] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* announce(duty.subject)
      yield* arrives("something else")
      yield* giveAll
      expect(asked).toEqual(["open", expect.stringContaining("something else")])
      const written = [["request.confirmed", duty.subject], ["duty", other.subject]]
      expect(yield* outbox(store)).toEqual(written)
      yield* giveAll
      expect(yield* outbox(store)).toEqual(written)
      // Giving a message is not an attempt at any duty
      expect(yield* store.rows("duty_state")).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect("what was said before a duty held does not announce it", () => {
    const { layer } = world({ opens: true, owed: [duty] })
    return Effect.gen(function*() {
      yield* setClock("2026-12-22T09:59:59.000Z")
      const store = yield* Store
      yield* announce(duty.subject)
      yield* giveAll
      expect(yield* outbox(store)).toEqual([["request.confirmed", duty.subject], ["duty", duty.subject]])
    }).pipe(Effect.provide(layer))
  })

  it.effect("writes no message for a duty that ended while the pass was at others", () => {
    const { layer } = world({ opens: true, owed: [duty], holds: false })
    return Effect.gen(function*() {
      yield* setClock()
      yield* giveAll
      expect(yield* outbox(yield* Store)).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a duty whose message cannot be written holds neither the next one nor what waits", () => {
    const bad = { ...duty, subject: "2026-12-22-clave", says: "It is longer than a message may be. ".repeat(10_000) }
    const { asked, layer, said } = world({ opens: true, owed: [{ ...bad, id: dutyId({ kind: duty.kind, subject: bad.subject, address: cto }) }, duty] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("hello")
      yield* giveAll
      expect(asked).toEqual(["open", expect.stringContaining("hello")])
      expect(yield* outbox(store)).toEqual([["duty", duty.subject]])
      expect(said).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect("what cannot be given three times in a row is a flag of its CTO, once in each streak", () => {
    const owed = [{ ...duty, id: dutyId({ kind: duty.kind, subject: "2026-12-22-clave", address: writer }), address: writer, says: "The key is sk-a1B2c3D4a1B2c3D4a1B2c3D4" }]
    const { layer, said } = world({ opens: true, owed })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      const flags = store.rows("outbox", { kind: "flag" })
      const tries = (times: number) => Effect.repeat(Effect.andThen(giveAll, pass("10 seconds")), { times: times - 1 })
      yield* tries(2)
      expect(yield* flags).toEqual([])
      yield* tries(1)
      expect(yield* flags).toMatchObject([{ address: lineCto, subject: writer }])
      const [flag] = yield* store.rows("flag")
      expect(yield* store.readText({ path: flag!.text_path, sha256: flag!.text_sha256 })).toContain("no-key")
      yield* tries(5)
      expect(yield* flags).toHaveLength(1)
      expect(said).toHaveLength(8)
      // It is mended, and it breaks again
      const [bad] = owed.splice(0)
      yield* tries(1)
      owed.push(bad!)
      yield* tries(3)
      expect(yield* flags).toHaveLength(2)
    }).pipe(Effect.provide(layer))
  })

  it.effect("the owner is told when it is the general CTO that cannot be opened", () => {
    const { asked, layer } = world({ opens: false })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("hello")
      yield* Effect.repeat(Effect.andThen(giveAll, pass("10 seconds")), { times: 5 })
      expect(asked).toHaveLength(6)
      expect(yield* store.rows("outbox")).toMatchObject([{ kind: "notice", address: "controller", subject: "2026-12-23-general-cto-120000" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a role whose turns fail five times in a row is a flag of its CTO", () => {
    const { layer } = world({ opens: true, stage: { now: "writing" } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* arrives("Write it", "yes", { address: writer })
      const failsOnce = giveAll.pipe(Effect.andThen(turnEnds(writer, { _tag: "Failed", why: "400: it has no more steps" })), Effect.andThen(pass("10 minutes")))
      yield* Effect.repeat(failsOnce, { times: 3 })
      expect(yield* store.rows("outbox")).toEqual([])
      yield* Effect.repeat(failsOnce, { times: 2 })
      expect(yield* store.rows("outbox")).toMatchObject([{ kind: "flag", address: lineCto, subject: writer }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("what dsh did not take waits again", () => {
    const { fails, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("hello")
      fails.message = true
      yield* giveAll
      expect(yield* store.rows("inbox")).toMatchObject([{ state: "waiting", given_to: null, attempts: 1 }])
      expect(yield* store.rows("session")).toMatchObject([{ state: "idle" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("what changed in the project is said again when dsh did not take it, and once when it did", () => {
    const { asked, fails, guidance, layer } = world({ opens: true })
    guidance.turn = "The decision d-0001 waits for the owner."
    return Effect.gen(function*() {
      yield* setClock()
      yield* arrives("hello")
      fails.message = true
      yield* giveAll
      fails.message = false
      yield* pass("10 seconds")
      yield* giveAll
      expect(asked.at(-1)).toMatch(/d-0001[^]*hello/)
      yield* turnEnds(cto, { _tag: "Ended" })
      yield* arrives("and then?")
      yield* giveAll
      expect(asked.at(-1)).toContain("and then?")
      expect(asked.at(-1)).not.toContain("d-0001")
    }).pipe(Effect.provide(layer))
  })

  it.effect("a turn that failed is given again after a rest that grows, and one that ended well is not", () => {
    const { asked, layer } = world({ opens: true })
    const refused = turnEnds(cto, { _tag: "Failed", why: "400" })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("hello")
      yield* giveAll
      expect(asked).toHaveLength(2)

      yield* refused
      yield* pass("9 seconds")
      yield* giveAll
      expect(asked).toHaveLength(2)
      yield* pass("1 second")
      yield* giveAll
      expect(asked).toHaveLength(3)
      expect(asked[2]).toMatch(/These are the same messages that you have above, and not new ones\.[^]*- reply about [^]*, id /)
      expect(asked[2]).not.toContain("hello")

      yield* refused
      yield* pass("19 seconds")
      yield* giveAll
      expect(asked).toHaveLength(3)
      yield* pass("1 second")
      yield* giveAll
      expect(asked).toHaveLength(4)

      yield* turnEnds(cto, { _tag: "Ended" })
      yield* giveAll
      expect(asked).toHaveLength(4)
      expect(yield* store.rows("inbox")).toMatchObject([{ state: "done", attempts: 2 }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("what a cut turn was given comes back as dsh has it: heard, still in its inbox, or nowhere", () => {
    const { asked, found, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const [heard, waits, lost] = ["apple", "pear", "plum"].map((text) => ({ text, message: Uuid.make(randomUUID()) }))
      for (const { message, text } of [heard!, waits!, lost!]) {
        yield* arrives(text, "yes", { message })
        yield* pass("1 second")
      }
      yield* giveAll
      const session = (yield* store.row("session", { address: cto }))!.id
      found.set(session, new Map([[heard!.message, "heard"], [waits!.message, "waiting"]]))
      yield* turnEnds(cto, { _tag: "Cancelled" })
      yield* giveAll
      const [same, ...whole] = asked.at(-1)!.split("\n\n---\n\n")
      expect(same).toContain(heard!.message)
      expect(same).not.toContain("apple")
      expect(whole.map((text) => [/id (\S+):/.exec(text)![1], text.includes("was cut"), text.split("\n\n").at(-1)])).toEqual([
        // dsh gives the one that it has, and not this text
        [waits!.message, true, "pear"],
        [lost!.message, true, "plum"]
      ])
    }).pipe(Effect.provide(layer))
  })

  it.effect("what changed is said again when the turn that said it was cut before a model had it", () => {
    const { asked, found, guidance, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      guidance.turn = "- The base is red."
      yield* arrives("hello")
      yield* giveAll
      found.delete((yield* store.row("session", { address: cto }))!.id)
      yield* turnEnds(cto, { _tag: "Cancelled" })
      yield* giveAll
      yield* turnEnds(cto, { _tag: "Cancelled" })
      yield* giveAll
      expect(asked.slice(1).map((text) => text.includes("The base is red"))).toEqual([true, true, false])
    }).pipe(Effect.provide(layer))
  })

  it.effect("what was cut when dsh ended waits again, with no rest", () => {
    const { asked, layer, open, said } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const check = {
        tree_key: TreeKey.make(sha256("a tree")),
        suite: "quick",
        attempt: 1,
        asked_by: Slug.make("supervisor"),
        state: "running",
        exit_code: null,
        log_path: "/a/log",
        seconds: null,
        started_at: duty.since,
        ended_at: null
      } as const
      yield* store.transaction((tx) => tx.insert("check_result", check))
      yield* arrives("hello")
      yield* giveAll
      open.clear()

      yield* recover
      expect(yield* store.rows("session")).toMatchObject([{ state: "idle", end_reason: "cut" }])
      expect(said).toEqual([expect.stringContaining("the turn of general-cto"), expect.stringContaining("the quick checks")])
      expect(yield* store.rows("check_result")).toMatchObject([{ state: "interrupted" }])
      yield* giveAll
      expect(asked.filter((what) => what.includes("hello"))).toHaveLength(2)
      expect(yield* store.row("session", { state: "busy" })).toMatchObject({ end_reason: null })

      // Nothing is cut twice
      yield* store.transaction((tx) => tx.update("session", {}, { state: "idle" }))
      yield* recover
      expect(said).toHaveLength(2)
    }).pipe(Effect.provide(layer))
  })
})

it.effect("an answer for the owner is its own message, and it is not sent again while nobody saw it", () => {
  const owed: Array<OwedNow> = []
  const { layer, said } = world({ opens: true, owed })
  return Effect.gen(function*() {
    yield* setClock()
    const store = yield* Store
    const controller = Address.make("controller")
    const reply = yield* store.transaction((tx) =>
      tx.send({ kind: "reply", from: cto, to: controller, subject: "web", reply_to: Uuid.make("7a0c9f2e-95d8-4f5c-9f0e-0d6a5a1b2c30"), body: { text: "Well" } }))
    owed.push({ ...duty, id: dutyId({ kind: "show", subject: reply, address: controller }), kind: "show", subject: reply, address: controller })
    yield* giveAll
    expect((yield* store.rows("outbox", { address: controller })).map(({ message }) => message)).toEqual([reply])
    // Nobody can write another one, so trying would fail in each pass
    expect(said).toEqual([])
  }).pipe(Effect.provide(layer))
})

describe("the conversation of a role", () => {
  it.effect("starts with a prompt that knows what its session will have", () => {
    const { guidance, layer } = world({ opens: true, stage: { now: "writing" } })
    guidance.has = ["web", "image-input"]
    return Effect.gen(function*() {
      const store = yield* Store
      yield* first
      const [row] = yield* store.rows("session", {})
      expect(yield* store.readText({ path: row!.brief_path!, sha256: row!.brief_sha256! })).toBe("You are `general-cto`. You have web, image-input.")
    }).pipe(Effect.provide(layer))
  })

  const first = Effect.gen(function*() {
    yield* setClock()
    yield* openChange
    yield* arrives("Write it", "yes", { address: writer })
    yield* giveAll
    yield* turnEnds(writer, { _tag: "Ended" })
    yield* (yield* Store).transaction((tx) => tx.update("session", { address: writer }, { turn: 1 }))
  })
  const repair: OwedNow = {
    ...duty, id: dutyId({ kind: "write", subject: dates, address: writer }), kind: "write", subject: dates, address: writer, priority: 4, says: "Repair it."
  }
  const sessions = Effect.flatMap(Store, (store) => Effect.map(store.rows("session", {}), (rows) => rows.map(({ end_reason, state }) => [state, end_reason]).sort()))
  const repairs = Effect.gen(function*() {
    yield* arrives("Its review failed", "yes", { address: writer, kind: "review.failed" })
    yield* giveAll
  })

  it.effect("goes on in a repair up to 100,000 tokens, and over them the repair starts a clean one", () => {
    const owed: Array<OwedNow> = []
    const { asked, layer, tokens } = world({ opens: true, owed, stage: { now: "writing" } })
    return Effect.gen(function*() {
      yield* first
      owed.push(repair)
      tokens.now = 100_000
      yield* repairs
      expect(yield* sessions).toEqual([["busy", null]])
      yield* turnEnds(writer, { _tag: "Ended" })
      owed.splice(0, 1, { ...repair, revision: sha256("rev 2") })
      tokens.now = 100_001
      yield* repairs
      expect(yield* sessions).toEqual([["busy", null], ["ended", expect.stringContaining("its conversation was long")]])
      expect(asked.filter((what) => what === "open")).toHaveLength(2)
      expect(asked.at(-1)).toContain("Its review failed")
    }).pipe(Effect.provide(layer))
  })

  it.effect("goes on with another account when the owner gives another one to its pool", () => {
    const { asked, layer, open } = world({ opens: true, stage: { now: "writing" } })
    return Effect.gen(function*() {
      yield* first
      const store = yield* Store
      const [session] = [...open]
      // It is what it had before the owner changed it
      yield* store.transaction((tx) => tx.update("session", {}, { account: AccountId.make("the-one-before") }))
      yield* arrives("go on", "yes", { address: writer })
      yield* giveAll
      expect(asked.slice(-2)).toEqual(["account main", expect.stringContaining("go on")])
      expect(yield* store.rows("session")).toMatchObject([{ id: session, state: "busy", account: "main" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("comes back with its conversation when the new account gives its model another window", () => {
    const { asked, comesBack, fails, layer, open } = world({ opens: true, stage: { now: "writing" } })
    return Effect.gen(function*() {
      yield* first
      const store = yield* Store
      const [session] = [...open]
      yield* store.transaction((tx) => tx.update("session", {}, { account: AccountId.make("the-one-before") }))
      yield* arrives("go on", "yes", { address: writer })
      fails.account = true
      comesBack.now = "yes"
      yield* giveAll
      expect(asked.slice(-2)).toEqual(["resume", expect.stringContaining("go on")])
      expect(yield* store.rows("session")).toMatchObject([{ id: session, state: "busy", account: "main" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("that somebody else opened at the same time is not a lost one, and its folder is there before dsh opens it", () => {
    const { asked, comesBack, folders, layer, open } = world({ opens: true })
    return Effect.gen(function*() {
      yield* arrives("hello")
      yield* giveAll
      yield* turnEnds(cto, { _tag: "Ended" })
      const [session] = [...open]
      open.clear()
      folders.length = 0
      comesBack.now = "by another"
      yield* arrives("go on")
      yield* giveAll
      expect(asked.slice(-2)).toEqual(["resume", expect.stringContaining("go on")])
      expect(yield* (yield* Store).rows("session")).toMatchObject([{ id: session, state: "busy" }])
      expect(folders[0]).toBe("bring general-cto")
    }).pipe(Effect.provide(layer))
  })
})

describe("what is over is not started again", () => {
  /** A reviewer that has its review. */
  const reviewing = Effect.gen(function*() {
    yield* setClock()
    yield* openChange
    yield* arrives("Review it", "yes", { address: reviewer, kind: "review.requested" })
    yield* giveAll
  })
  const verdict = Effect.flatMap(Store, (store) => store.transaction((tx) => tx.update("review", { state: "running" }, { state: "passed" })))
  const reviews = Effect.flatMap(Store, (store) => Effect.map(store.rows("review"), (rows) => rows.map(({ state }) => state).sort()))
  const messages = Effect.flatMap(Store, (store) => Effect.map(store.rows("inbox"), (rows) => rows.map(({ state }) => state)))

  const cuts = {
    "refused": turnEnds(reviewer, { _tag: "Failed", why: "400" }),
    "cut when dsh ended": recover
  }
  for (const [how, ends] of Object.entries(cuts)) {
    it.effect(`a reviewer whose turn was ${how} after its verdict is closed, and there is no other one`, () => {
      const stage = { now: "reviewing" as Stage }
      const { asked, layer } = world({ opens: true, stage })
      return Effect.gen(function*() {
        yield* reviewing
        yield* verdict
        stage.now = "approving"
        yield* ends
        yield* pass("1 hour")
        yield* closeEnded
        yield* giveAll
        expect(yield* messages).toEqual(["done"])
        expect(asked).toHaveLength(2)
        expect(yield* reviews).toEqual(["passed"])
        expect(yield* (yield* Store).rows("session")).toMatchObject([{ state: "ended", end_reason: "it did what it was for" }])
      }).pipe(Effect.provide(layer))
    })

    it.effect(`one whose turn was ${how} before its verdict goes on with its review`, () => {
      const { asked, layer } = world({ opens: true, stage: { now: "reviewing" } })
      return Effect.gen(function*() {
        yield* reviewing
        yield* ends
        yield* pass("1 hour")
        yield* closeEnded
        yield* giveAll
        expect(asked).toEqual(["open", expect.stringContaining("Review it"), expect.stringContaining("the same messages that you have above")])
        expect(yield* reviews).toEqual(["running"])
      }).pipe(Effect.provide(layer))
    })
  }

  it.effect("a writer whose turn was cut when its change had ended is closed, and there is no other one", () => {
    const { asked, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* arrives("Write it", "yes", { address: writer, kind: "change.assigned" })
      yield* giveAll
      yield* store.transaction((tx) => tx.update("change", { name: dates }, { state: "merged" }))
      yield* recover
      yield* closeEnded
      yield* giveAll
      expect(yield* messages).toEqual(["done"])
      expect(asked).toHaveLength(2)
      expect((yield* store.rows("session")).map(({ state }) => state)).toEqual(["ended"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("what waits for a change that ended is dropped, and it is said", () => {
    const { asked, layer } = world({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* store.transaction((tx) => tx.update("change", { name: dates }, { state: "abandoned" }))
      yield* arrives("Are you there?", "yes", { address: writer })
      yield* giveAll
      expect(asked).toEqual([])
      expect(yield* store.rows("inbox")).toMatchObject([{ state: "dropped" }])
      expect(yield* store.rows("event", { kind: "message.dropped" })).toMatchObject([{ subject: dates, data: { address: writer, reason: "dates ended" } }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("only the asker hears why its question was dropped, on its next turn", () => {
    const { asked, layer } = world({ opens: true, stage: { now: "writing" } })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      const store = yield* Store
      yield* arrives("Write it.", "yes", { address: writer })
      yield* giveAll
      const session = (yield* store.row("session", { address: writer }))!.id
      yield* keepEvent({ _tag: "TurnStarted", session, turn: 1 })
      const message = Uuid.make(randomUUID())
      yield* arrives("Which date?", "yes", { kind: "question", address: reviewer, from_address: writer, message })
      yield* arrives("Read it.", "yes", { kind: "review.requested", address: reviewer, from_address: writer })
      yield* giveAll
      yield* turnEnds(writer, { _tag: "Ended" })
      yield* arrives("Look at the dates.")
      yield* giveAll
      expect(asked.at(-1)).toContain("Look at the dates.")
      expect(asked.at(-1)).not.toContain("not delivered")
      yield* arrives("Go on.", "yes", { address: writer })
      yield* giveAll
      expect(asked.at(-1)).toContain(`Your question ${message} to reviewer/dates was not delivered because dates is not waiting for a review.`)
      expect(asked.at(-1)?.match(/not delivered/g)).toHaveLength(1)
      yield* keepEvent({ _tag: "TurnStarted", session, turn: 2 })
      yield* turnEnds(writer, { _tag: "Ended" })
      yield* arrives("One more thing.", "yes", { address: writer })
      yield* giveAll
      expect(asked.at(-1)).toContain("One more thing.")
      expect(asked.at(-1)).not.toContain("not delivered")
    }).pipe(Effect.provide(layer))
  })

  it.effect("a reminder also tells the asker why its question was dropped", () => {
    const { goals, layer } = world({ opens: true, stage: { now: "writing" }, owed: [duty] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      yield* arrives("Open the items.", "yes", { kind: "duty", message: dutyMessageId({ ...duty, duty: duty.id }) })
      yield* giveAll
      yield* arrives("Which date?", "yes", { kind: "question", address: reviewer, from_address: cto })
      yield* giveAll
      yield* turnEnds(cto, { _tag: "Ended" })
      yield* giveAll
      expect([...goals.values()][0]?.text).toContain("to reviewer/dates was not delivered because dates is not waiting for a review.")
    }).pipe(Effect.provide(layer))
  })

  it.effect("nobody is opened for a review that was given. What else was said waits for the next one", () => {
    const stage = { now: "approving" as Stage }
    const { asked, layer } = world({ opens: true, stage })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      yield* arrives("Review the submission 1", "yes", { address: reviewer, kind: "duty" })
      yield* arrives("Look at the totals too", "yes", { address: reviewer })
      yield* giveAll
      expect(asked).toEqual([])
      expect((yield* store.rows("inbox", {}, { order: ["kind"] })).map(({ kind, state }) => [kind, state])).toEqual([["duty", "dropped"], ["reply", "waiting"]])

      stage.now = "reviewing"
      yield* giveAll
      expect(asked).toEqual(["open", expect.not.stringContaining("the submission 1")])
      expect(asked[1]).toContain("the totals too")
    }).pipe(Effect.provide(layer))
  })

  it.effect("a duty that is still owed by one that nobody is opened for is dropped once, and waits again when it is wanted", () => {
    const stage = { now: "approving" as Stage }
    const question = Uuid.make(randomUUID())
    const answer = { ...duty, id: dutyId({ kind: "answer", subject: question, address: reviewer }), kind: "answer" as const, subject: question, address: reviewer, says: "You owe an answer." }
    const { asked, layer } = world({ opens: true, stage, owed: [answer] })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* openChange
      const message = dutyMessageId({ duty: answer.id, revision: answer.revision, given: 0, attempt: 0 })
      yield* say({ who: reviewer, duty: answer, waits: null, passed: false, used: 0, attempts: defaults.duties.attempts, id: message })
      yield* arrives("You owe an answer.", "yes", { address: reviewer, kind: "duty", message })
      for (let passes = 0; passes < 4; passes++) {
        yield* giveAll
        yield* pass("11 seconds")
      }
      expect(asked).toEqual([])
      expect(yield* store.rows("inbox")).toMatchObject([{ message, state: "dropped" }])
      expect(yield* store.rows("event", { kind: "message.dropped" })).toHaveLength(1)

      stage.now = "reviewing"
      yield* giveAll
      expect(asked).toEqual(["open", expect.stringContaining("You owe an answer.")])
      expect(yield* store.rows("event", { kind: "message.dropped" })).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })

  it.effect("the next round is not given to the reviewer of the last one", () => {
    const { asked, layer } = world({ opens: true, stage: { now: "reviewing" } })
    return Effect.gen(function*() {
      yield* reviewing
      yield* verdict
      yield* turnEnds(reviewer, { _tag: "Ended" })
      yield* arrives("Review it again", "yes", { address: reviewer, kind: "review.requested" })
      yield* giveAll
      expect(asked).toHaveLength(2)
      yield* closeEnded
      yield* giveAll
      expect(asked.slice(2)).toEqual(["open", expect.stringContaining("Review it again")])
      expect(yield* reviews).toEqual(["passed", "running"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("its folders are made again when nothing of the last reviewer runs in them. What the writer runs goes on", () => {
    const { layer, reviews } = world({ opens: true, stage: { now: "reviewing" } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) =>
        Effect.forEach([["branch", "stopping"], ["change", "ready"]] as const, ([side, state]) =>
          tx.insert("serve", {
            change: dates, side, state, commit: null, unsaved: null, port_base: null, pid: null, pid_started_at: null, log_path: null,
            asked_by: writer, asked_at: tx.at, ready_at: null, ended_at: null, end_reason: null
          })))
      yield* openChange
      yield* arrives("Review it", "yes", { address: reviewer, kind: "review.requested" })
      const giving = yield* Effect.forkChild(giveAll)
      yield* pass("5 seconds")
      expect(reviews).toEqual([])
      yield* store.transaction((tx) => tx.update("serve", { change: dates, side: "branch" }, { state: "stopped" }))
      // Less than what it waits at most
      yield* pass("5 seconds")
      yield* Fiber.join(giving)
      expect(reviews).toEqual(["made"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a reviewer that did not open leaves no review running", () => {
    const { layer } = world({ opens: false, stage: { now: "reviewing" } })
    return Effect.gen(function*() {
      yield* reviewing
      yield* pass("10 seconds")
      yield* giveAll
      expect(yield* reviews).toEqual(["stopped", "stopped"])
      expect(yield* messages).toEqual(["waiting"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a session that was being opened when dsh ended is over, and its review too", () => {
    const { asked, layer, said } = world({ opens: true, stage: { now: "reviewing" } })
    return Effect.gen(function*() {
      yield* reviewing
      const store = yield* Store
      yield* store.transaction((tx) => tx.update("session", {}, { state: "starting", dsh_session: null }))
      yield* store.transaction((tx) => tx.update("inbox", {}, { state: "waiting", given_to: null }))
      yield* recover
      expect(said).toEqual([expect.stringContaining(`the opening of ${reviewer}`)])
      yield* giveAll
      expect(asked.filter((what) => what === "open" || what === "resume")).toEqual(["open", "open"])
      expect(yield* reviews).toEqual(["running", "stopped"])
    }).pipe(Effect.provide(layer))
  })
})

it.effect("a job that fails keeps its name for ten seconds, and one that ends well does not", () =>
  Effect.gen(function*() {
    const ended = yield* Ref.make(false)
    const job = yield* Effect.forkChild(Effect.ensuring(Effect.exit(restIfItFails(Effect.fail(why))), Ref.set(ended, true)))
    yield* pass("9 seconds")
    expect(yield* Ref.get(ended)).toBe(false)
    yield* pass("1 second")
    yield* Fiber.join(job)
    expect(yield* Ref.get(ended)).toBe(true)
    expect(yield* restIfItFails(Effect.succeed("done"))).toBe("done")
  }))
