import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { defaultProject, startingRecords } from "../../../test/support/world.ts"
import product from "../../programs/product.ts"
import { one } from "../../core/architectures/fixtures/programs.ts"
import { giveAgain } from "../../core/duties/state/give-again.ts"
import { waitingDuties } from "../../core/owner/waits.ts"
import { askFile, sheetFile } from "../../core/product/fixtures/files.ts"
import { productOf } from "../../core/product/now.ts"
import { Address } from "../../core/schema/address.ts"
import { dutyId, dutyRevision } from "../../core/schema/duties.ts"
import type { DatedId } from "../../core/schema/ids.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { layerTeam, sessionOf } from "../../core/stages/fixtures/team.ts"
import type { OwedNow } from "../../core/services/duties.ts"
import { arrives as arrivesAt, cto, duty, turnEnds, world } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { isDone, isWanted } from "./over.ts"
import { giveUp } from "./pass-up.ts"
import { tasksNow } from "./settle.ts"
import { above } from "./task.ts"

// When a session of the product role is over, and what is left for it then.

const web = Address.make("line-cto/web")
const goneLine = Address.make("line-cto/gone")
const sheets = { for: "sheet", requests: ["2026-12-23-cenas"] }
const files = {
  ...startingRecords({ lines: ["web", "core"], started_on: "2.0" }),
  ...sheetFile(),
  ...askFile("2026-12-23-ficha", "La ficha", sheets),
  ...askFile("2026-12-22-lista", "La ficha", { ...sheets, state: "answered" }),
  ...askFile("2026-12-21-cerrada", "La ficha", { ...sheets, state: "closed", closed: { at: "2026-12-21T10:00:00.000Z", words: "Sí" } }),
  ...askFile("2026-12-20-dejada", "La prueba", { for: "trial", milestone: "m1", state: "dropped" })
}
const test = (name: string, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTeam({ records: { files } }) as any)) as Effect.Effect<unknown>, 30_000)

const waitingFor = (address: Address) => Effect.flatMap(Store, (store) => store.rows("inbox", { address, state: "waiting" }))
const says = (address: Address, subject: string) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => tx.send({ kind: "question", from: web, to: address, subject: subject as never, body: { text: "¿Algo más?" } })))
/** The board brought it to its inbox. */
const arrives = Effect.fnUntraced(function*(address: Address, subject: string) {
  const store = yield* Store
  const message = yield* says(address, subject)
  const { body_path, body_sha256, kind } = (yield* store.row("outbox", { message }))!
  yield* store.transaction((tx) =>
    tx.insert("inbox", { message, kind, address, from_address: web, subject: subject as never, wakes: "yes", reply_to: null, state: "waiting", given_to: null, attempts: 0, body_path, body_sha256, at: tx.at }))
})

test("its session is over when it answers, and the role above it is who asked", Effect.gen(function*() {
  const store = yield* Store
  const { id } = yield* one(web, product, "ask", { slug: "menu", for: "question", what: "¿Qué ve Ana?" })
  const its = productOf(id)
  const session = yield* sessionOf(its, { change: null })
  expect(yield* above(its)).toBe(web)
  expect(yield* isDone(store, session)).toBe(false)
  yield* one(its, product, "answer", { answer: "Las cantidades." }, { filled: { id } })
  expect(yield* isDone(store, session)).toBe(true)
  // A sheet that waits for the owner has no session either: the next round is of a new one
  for (const [name, over] of [["2026-12-23-ficha", false], ["2026-12-22-lista", true], ["2026-12-21-cerrada", true], ["2026-12-20-dejada", true]] as const) {
    expect([name, yield* isDone(store, yield* sessionOf(productOf(name), { change: null }))]).toEqual([name, over])
  }
}))

test("a message to an ask that is over is dropped, and one to a sheet that waits for the owner is not", Effect.gen(function*() {
  const store = yield* Store
  for (const name of ["2026-12-23-ficha", "2026-12-22-lista"]) {
    const address = productOf(name)
    yield* arrives(address, name)
    expect([name, yield* isWanted(address, yield* waitingFor(address))]).toEqual([name, true])
    expect(yield* waitingFor(address)).toHaveLength(1)
  }
  for (const name of ["2026-12-21-cerrada", "2026-12-20-dejada", "2026-12-19-nunca"]) {
    const address = productOf(name)
    yield* arrives(address, name)
    expect([name, yield* isWanted(address, yield* waitingFor(address))]).toEqual([name, false])
    expect(yield* store.rows("inbox", { address })).toMatchObject([{ state: "dropped" }])
    expect(yield* store.rows("event", { kind: "message.dropped", subject: name as never })).toMatchObject([{ data: { address } }])
  }
}))

test("a duty of an ask that is over does not count as waiting", Effect.gen(function*() {
  const store = yield* Store
  yield* store.transaction((tx) =>
    Effect.forEach(["2026-12-23-ficha", "2026-12-22-lista", "2026-12-21-cerrada"], (subject) =>
      tx.insert("duty_state", {
        duty: dutyId({ kind: "product", subject: subject as DatedId, address: productOf(subject) }),
        revision: dutyRevision("product", { for: "sheet", rev: 1 }),
        since: tx.at, given: 0, attempt: 0, waits_for: "reply", waits_since: tx.at, passed_to: null
      }), { discard: true }))
  expect((yield* waitingDuties).map(({ subject }) => subject)).toEqual(["2026-12-23-ficha"])
}))

describe("who asked is not there any more", () => {
  const architecture = (state: string) => ({
    "architecture/adr/2026-12-20-dates.md": `---\nformat: "2.0"\nrev: 1\nstate: ${state}\nasked_by: line-cto/web\nitems: []\nmust_hold: []\nleft_out: nothing\nstates: "no"\nmodel: null\nfresh_read: null\nkind: change\npoints: []\nstage: null\nconditions: []\ncloses_door: null\ntakes_place_of: null\nlevel: 1\nsigns: []\n---\n${["Problem", "Decision"].map((one) => `## ${one}\n\n### Uno\n`).join("\n")}`
  })
  const researchOf = (asked_by: string) => ({
    "research/2026-12-23-ingredientes.md": `---\nformat: "2.0"\nrev: 1\nstate: asked\nasked_by: ${asked_by}\ncommit: not recorded\ngroup: 00000000-0000-4000-8000-000000000001\ndecides: what the menu shows\nknown: nothing\nenough: one capture\nmodel: any\n---\n## Question\n\nWhich recipes?\n\n## Answer\n\n## Sources\n\n## Against\n`
  })
  const menu = "2026-12-23-menu"
  const architect = Address.make("architect/2026-12-20-dates")
  const its = productOf(menu)
  const researcher = Address.make("researcher/2026-12-23-ingredientes")
  const owedBy = (address: Address, kind: "product" | "research", subject: string): OwedNow => ({
    ...duty, id: dutyId({ kind, subject: subject as DatedId, address }), kind, subject: subject as DatedId, address, says: "the answer to it"
  })
  const answer = owedBy(its, "product", menu)
  /** The bus brings each message of the supervisor to who it is for. */
  const travels = Effect.gen(function*() {
    const store = yield* Store
    const arrived = new Set((yield* store.rows("inbox")).map(({ message }) => message))
    for (const { address, body_path, body_sha256, from_address, kind, message, subject } of yield* store.rows("outbox")) {
      if (arrived.has(message)) continue
      yield* store.transaction((tx) =>
        tx.insert("inbox", { message, address, kind, subject, from_address, reply_to: null, wakes: "yes", state: "waiting", given_to: null, attempts: 0, body_path, body_sha256, at: tx.at }))
    }
  })
  const passes = Effect.andThen(giveAll, Effect.andThen(travels, giveAll))
  const threeTimes = (address: Address) =>
    Effect.gen(function*() {
      for (let turn = 0; turn < 3; turn += 1) {
        yield* passes
        yield* turnEnds(address, { _tag: "Ended" })
      }
    })
  const stateOf = ({ id, revision }: OwedNow) => Effect.flatMap(Store, (store) => store.row("duty_state", { duty: id, revision }))
  const escalated = Effect.flatMap(Store, (store) => Effect.map(store.rows("outbox", { kind: "duty.escalated" }), (all) => all.map(({ address }) => address)))
  const row = defaultProject.roles["general-cto"]!
  const roles = { ...defaultProject.roles, product: row, researcher: row, architect: row, "line-cto": row }
  const base = { ...startingRecords({ lines: ["web", "core"], started_on: "2.0", roles }), ...sheetFile() }

  const cases = [
    ["its architecture is over", answer, { ...architecture("superseded"), ...askFile(menu, "¿Qué ve Ana?", { asked_by: architect }) }],
    ["its line is over", answer, askFile(menu, "¿Qué ve Ana?", { asked_by: goneLine })],
    ["and it was the product role, for a researcher", owedBy(researcher, "research", "2026-12-23-ingredientes"), { ...askFile(menu, "¿Qué ve Ana?", { state: "answered" }), ...researchOf(its) }]
  ] as const
  for (const [why, owed, others] of cases) {
    it.effect(`so what nobody answered passes to the general CTO: ${why}`, () => {
      const { asked, layer } = world({ opens: true, owed: [owed], records: { files: { ...base, ...others } } })
      return Effect.gen(function*() {
        yield* setClock()
        yield* threeTimes(owed.address)
        expect(yield* stateOf(owed)).toMatchObject({ attempt: 3, waits_for: "cto", passed_to: cto })
        yield* passes
        expect(yield* escalated).toEqual([cto])
        expect(asked.at(-1)).toContain(`mstack send ${owed.address} --reply-to`)
        expect(yield* (yield* Store).rows("session", { address: cto })).toHaveLength(1)
      }).pipe(Effect.provide(layer))
    })
  }

  it.effect("and what was given again while the pass looked at it is not taken from who owes it", () => {
    const { layer } = world({ opens: true, owed: [answer], records: { files: { ...base, ...askFile(menu, "¿Qué ve Ana?", { asked_by: goneLine }) } } })
    return Effect.gen(function*() {
      yield* setClock()
      yield* threeTimes(its)
      const [asItWas] = yield* tasksNow
      const store = yield* Store
      yield* store.transaction((tx) => giveAgain(tx, answer.id))
      yield* store.transaction((tx) => giveUp(tx, asItWas!, { to: cto, owed: "the answer", again: "mstack send" } as never))
      expect(yield* stateOf(answer)).toMatchObject({ given: 1, attempt: 0, passed_to: null })
      expect(yield* escalated).toEqual([cto])
    }).pipe(Effect.provide(layer))
  })

  it.effect("and it left with the duty in its hands, so it passes to the general CTO", () => {
    const records = { files: { ...base, ...architecture("drafting"), ...askFile(menu, "¿Qué ve Ana?", { asked_by: architect }) } }
    const { asked, layer } = world({ opens: true, owed: [answer], records })
    return Effect.gen(function*() {
      yield* setClock()
      yield* threeTimes(its)
      expect(yield* stateOf(answer)).toMatchObject({ attempt: 3, passed_to: architect })
      yield* passes
      const records = yield* Records
      const { value } = yield* records.get("architecture", "2026-12-20-dates")
      yield* records.write({ by: cto, says: "Drop it", records: [{ kind: "architecture", id: "2026-12-20-dates", rev: value.header.rev, value: { ...value, header: { ...value.header, state: "superseded" } } }] } as never)
      yield* turnEnds(architect, { _tag: "Ended" })
      yield* passes
      yield* passes
      expect(yield* stateOf(answer)).toMatchObject({ attempt: 6, waits_for: "cto", passed_to: cto })
      expect((yield* escalated).toSorted()).toEqual([architect, cto])
      expect(asked.at(-1)).toContain(`mstack send ${its} --reply-to`)
    }).pipe(Effect.provide(layer))
  })

  it.effect("so its answer is dropped, like all that waits for a line that is not there", () => {
    const { layer } = world({ opens: true, records: { files: base } })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrivesAt("Las cantidades.", "yes", { address: goneLine, kind: "product.answered", from_address: its, subject: menu as DatedId })
      yield* giveAll
      expect(yield* store.rows("inbox")).toMatchObject([{ kind: "product.answered", state: "dropped" }])
      expect(yield* store.rows("event", { kind: "message.dropped" })).toMatchObject([{ data: { address: goneLine } }])
      expect(yield* store.rows("session")).toEqual([])
      // A line that is there gets its own
      yield* arrivesAt("Las cantidades.", "yes", { address: web, kind: "product.answered", from_address: its, subject: menu as DatedId })
      yield* arrivesAt("Lee esto", "yes", { address: goneLine })
      yield* giveAll
      expect((yield* store.rows("session")).map(({ address }) => address)).toEqual([web])
      expect(yield* store.rows("inbox", { address: goneLine, state: "waiting" })).toEqual([])
    }).pipe(Effect.provide(layer))
  })
})
