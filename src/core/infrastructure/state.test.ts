import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { pass, setClock } from "../../../test/support/clock.ts"
import { defaultProject, infrastructureState } from "../../../test/support/world.ts"
import flag from "../../programs/flag.ts"
import record from "../../programs/record.ts"
import { cto, header, infra, ownerSaid, web } from "../architectures/fixtures/method.ts"
import { one, owedOf, owes } from "../architectures/fixtures/programs.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import { printYaml } from "../schema/codec.ts"
import { InfraEventKind } from "../schema/infra-events.ts"
import { DatedId, Day, Uuid } from "../schema/ids.ts"
import { ctoOfLine } from "../schema/records/project.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { itemFile, layerTeam, news, refusal, sessionOf } from "../stages/fixtures/team.ts"
import { answersFor, eventId, eventMessage, owedFacts } from "./events.ts"
import type { InfraEvent } from "./events.ts"
import { setUpInfrastructure } from "./set-up.ts"
import { bringEvents, eventsOfNow, eventsOfRecords, isHeldBy, openEvents } from "./state.ts"

// What wakes the infrastructure CTO, and the record that answers it. The store is lost here and made again.

const test = (name: string, body: Effect.Effect<unknown, unknown, any>, records: Readonly<Record<string, string | null>> = {}) =>
  it.effect(name, () =>
    (body as Effect.Effect<unknown>).pipe(
      Effect.provide(layerTeam({ realRecords: true, world: { project: defaultProject, records: { ...ownerSaid, ...records } as never } }) as any)
    ) as Effect.Effect<unknown>, 90_000)

const leak = (at: number): InfraEvent =>
  ({ kind: "leak.detected", id: eventId("leak.detected", "unknown", { at }), subject: "unknown", facts: { where: [`Line ${at} of src/dates.txt`] } })
const ten = Array.from({ length: 10 }, (_, at) => leak(at))

/** What the supervisor does with a message: it goes to a session, and is of it from then on. */
const givesAll = Effect.gen(function*() {
  const store = yield* Store
  const { id: session } = yield* sessionOf(infra)
  const had = new Set((yield* store.rows("inbox")).map(({ message }) => message))
  const sent = (yield* store.rows("outbox", { address: infra })).filter(({ message }) => !had.has(message))
  yield* store.transaction((tx) =>
    Effect.forEach(sent, ({ body_path, body_sha256, from_address, kind, message, subject, wakes }) =>
      tx.insert("inbox", { message, address: infra, kind, subject, from_address, reply_to: null, wakes, state: "given", given_to: session, attempts: 1, body_path, body_sha256, at: tx.at }), { discard: true })
  )
  return session
})
/** The entries with descriptions are the ones that 2.0.3 wrote. */
const writes = (answered: ReadonlyArray<Uuid | { readonly event: Uuid; readonly did: string }>, rev = 1) =>
  Effect.andThen(pass("1 minute"), one(infra, record, "put", { kind: "infrastructure-state", rev, record: infrastructureState({ answered }) }))
const did = (events: ReadonlyArray<InfraEvent>, what = "Revoked") => events.map(({ id }) => ({ event: id, did: what }))
const rows = Effect.flatMap(Store, (store) => store.rows("infra_event", {}, { order: ["at", "id"] }))
/** The store as a new one has it. */
const loses = Effect.flatMap(Store, (store) =>
  store.transaction((tx) => Effect.forEach(["infra_event", "inbox", "outbox"] as const, (name) => tx.remove(name, {}), { discard: true })))

describe("the events of one wake", () => {
  test("are ten duties, and only the ones named by id end", Effect.gen(function*() {
    expect(yield* bringEvents(ten)).toHaveLength(10)
    // Told twice, they are the same ten
    expect(yield* bringEvents(ten)).toEqual([])
    expect(yield* owes("infrastructure")).toHaveLength(10)
    expect(yield* news("unknown")).toHaveLength(10)
    const session = yield* givesAll
    expect(yield* isHeldBy(session)).toBe(true)

    const unknown = Uuid.make("7f1b0c9e-0000-4000-8000-000000000009")
    yield* writes([unknown, ...ten.slice(1).map(({ id }) => id)])
    expect(yield* header("infrastructure-state")).toMatchObject({ rev: 2 })
    expect(yield* owes("infrastructure")).toEqual([`${infra}: unknown`])
    expect(yield* isHeldBy(session)).toBe(true)

    // One that came meanwhile, and that this session does not know, stops nobody
    const [later] = yield* bringEvents([leak(10)])
    yield* writes([ten[0]!.id], 2)
    expect((yield* rows).filter(({ answered_at }) => answered_at === null).map(({ id }) => id)).toEqual([later!.id])
    expect(yield* isHeldBy(session)).toBe(false)
    expect((yield* owedOf("infrastructure")).map(({ says }) => says)).toEqual([expect.stringContaining(later!.id)])
  }))

  test("have the message that the duty would send, and the leak has a copy for the general CTO", Effect.gen(function*() {
    const event = leak(0)
    yield* bringEvents([event])
    const [duty] = yield* owedOf("infrastructure")
    const [sent] = yield* Effect.flatMap(Store, (store) => store.rows("outbox"))
    expect(sent).toMatchObject({ address: answersFor, copy_to: cto, kind: "leak.detected", wakes: "yes" })
    const revision = dutyRevision("infrastructure", owedFacts(event))
    expect(duty!.revision).toBe(revision)
    expect(sent!.message).toBe(dutyMessageId({ duty: dutyId({ kind: "infrastructure", subject: "unknown", address: answersFor }), revision, given: 0, attempt: 0 }))
    expect(eventMessage(event)).toMatchObject({ body: { event: event.id, where: ["Line 0 of src/dates.txt"] } })
  }))

  test("are closed by the next start when the program was cut after the record", Effect.gen(function*() {
    yield* bringEvents([leak(0)])
    yield* givesAll
    const store = yield* Store
    // The record is there, and the store does not know it
    const cut = Effect.provideService(writes(did([leak(0)])), Store, { ...store, transaction: () => Effect.interrupt } as never)
    yield* Effect.exit(cut)
    expect(yield* header("infrastructure-state")).toMatchObject({ rev: 2 })
    yield* eventsOfRecords
    expect(yield* rows).toMatchObject([{ did: "Revoked" }])
  }))
})

describe("a project with no `infrastructure/state.md`", () => {
  test("owes the first wake, that writes it, and nothing asks for a target", Effect.gen(function*() {
    expect(yield* owes("infrastructure")).toEqual([`${infra}: infrastructure`])
    // The goal changed, and there is nobody to tell: that wake reads all of it
    yield* one(cto, record, "put", { kind: "project", rev: 1, record: printYaml({ ...defaultProject, goal: "Que lo use todo el país" }) })
    expect(yield* rows).toEqual([])
    yield* writes([], 0)
    expect(yield* owes("infrastructure")).toEqual([])
    expect(yield* Effect.flatMap(Records, (records) => records.list("architecture"))).toEqual([])
    yield* eventsOfRecords
    expect(yield* rows).toEqual([])
  }), { "infrastructure/state.md": null })
})

describe("a project that is here already", () => {
  const old = printYaml({ ...defaultProject, lines: ["web"] })
  test("gets its line and the two runbooks of the owner once, and keeps a separate CTO for its product line", Effect.gen(function*() {
    yield* setUpInfrastructure(Day.make("2026-12-23"))
    const { lines, rev } = yield* header("project")
    expect([lines, rev]).toEqual([["web", "infrastructure"], 2])
    const { value: { header: project } } = yield* Effect.flatMap(Records, (records) => records.get("project"))
    expect(ctoOfLine(project, lines[0])).toBe(web)
    expect(ctoOfLine(project, lines[1]!)).toBe(infra)
    for (const id of ["leak", "bootstrap"]) expect(yield* header("runbook", id)).toMatchObject({ rev: 1, area: "infrastructure", cto: infra })
    yield* setUpInfrastructure(Day.make("2026-12-24"))
    expect(yield* header("project")).toMatchObject({ rev: 2 })
    expect(yield* header("runbook", "bootstrap")).toMatchObject({ rev: 1 })
    // Nobody changed the goal
    yield* eventsOfRecords
    expect(yield* rows).toEqual([])
  }), { "project.yaml": old, "runbooks/leak.md": null })
})

describe("the goal", () => {
  const puts = (rev: number, change: object) => one(cto, record, "put", { kind: "project", rev, record: printYaml({ ...defaultProject, ...change }) })

  test("that changes is told once, and nothing else of the project is", Effect.gen(function*() {
    yield* puts(1, { retention_days: 30 })
    expect(yield* rows).toEqual([])
    yield* puts(2, { retention_days: 30, goal: "Que lo use todo el país" })
    expect(yield* news("project")).toMatchObject([{
      kind: "goal.changed",
      from: cto,
      to: infra,
      body: { was: "Que un estudio contable facture sin errores de fecha. (level: pilot)", is: "Que lo use todo el país (level: pilot)" }
    }])
    yield* eventsOfRecords
    expect(yield* rows).toHaveLength(1)
  }))

  test("keeps the line of infrastructure in the project", Effect.gen(function*() {
    expect(yield* refusal(puts(1, { lines: ["web"] }))).toBe("infrastructure-line")
    expect(yield* puts(1, { lines: ["web", "api", "infrastructure"] })).toMatchObject({ rev: 2 })
  }))
})

const credential = (name: string, due: string, by = "owner") => ({
  name, what: "runtime-secret", environment: "production", created_by: "owner", lives_in: "The store of the provider", used_by: ["api"],
  can: "Read every invoice", rotation: { due, how: "runbooks/rotate.md" }, revoke: { by, how: "The page of the store" }, logged_in: "The log of the store"
})
const inventory = (...credentials: ReadonlyArray<object>) => printYaml({ format: "2.0", rev: 1, credentials, tools: [], test_keys: null })
const restore = (drill: object) => {
  const text = readFileSync(new URL("../../../guidance/templates/bootstrap.md", import.meta.url), "utf8")
  return text.replace("schedule: null\n", `schedule: null\ndrill: ${JSON.stringify(drill)}\n`)
}

describe("the dates", () => {
  test("of a credential and of a drill are events on their day, and again only with another date", Effect.gen(function*() {
    yield* one(infra, record, "put", { kind: "credentials", rev: 0, record: inventory(credential("DATABASE_URL", "2026-12-24"), credential("MAIL_KEY", "2027-03-01", "pipeline")) })
    yield* one(infra, record, "put", { kind: "runbook", id: "restore", rev: 0, record: restore({ due: "2026-12-24", last: "2026-09-24", showed: "It took an hour" }) })
    expect(yield* rows).toEqual([])
    yield* setClock("2026-12-24T00:00:00.000Z")
    expect((yield* eventsOfNow).map(({ kind, subject }) => [kind, subject])).toEqual([["credential.due", "DATABASE_URL"], ["restore.due", "restore"]])
    expect(yield* news("DATABASE_URL")).toMatchObject([{ kind: "credential.due", to: infra, copy_to: null, body: { due: "2026-12-24", how: "runbooks/rotate.md", by: "owner" } }])
    expect(yield* news("restore")).toMatchObject([{ kind: "restore.due", body: { last: "2026-09-24", showed: "It took an hour" } }])
    expect(yield* eventsOfNow).toEqual([])

    yield* givesAll
    const due = (yield* openEvents).map(({ event }) => event)
    yield* writes(did(due, "The owner has the step"))
    yield* eventsOfNow
    expect(yield* owes("infrastructure")).toEqual([])
    // The day that is written behind is said at once, also when it is another one
    yield* one(infra, record, "put", { kind: "credentials", rev: 1, record: inventory(credential("DATABASE_URL", "2026-12-20")) })
    expect(yield* owes("infrastructure")).toEqual([`${infra}: DATABASE_URL`])
  }))

  test("are of who answers for them: nobody else writes the inventory, and it writes no runbook of another area", Effect.gen(function*() {
    for (const by of [cto, web]) {
      expect(yield* refusal(one(by, record, "put", { kind: "credentials", rev: 0, record: inventory() }))).toBe("not-your-record")
      expect(yield* refusal(one(by, record, "put", { kind: "infrastructure-state", rev: 1, record: infrastructureState() }))).toBe("not-your-record")
    }
    const other = restore({ due: "2027-01-01", last: null, showed: null }).replace("area: infrastructure", "area: data")
    expect(yield* refusal(one(infra, record, "put", { kind: "runbook", id: "copies", rev: 0, record: other }))).toBe("not-your-record")
  }))
})

describe("a release that ended", () => {
  const at = "2026-12-23T10:00:00.000Z"
  const ends = (slug: string, state: "running" | "finished" | "failed") =>
    Effect.flatMap(Records, (records) =>
      records.write({
        records: [{
          kind: "release",
          id: DatedId.make(`2026-12-23-${slug}`),
          rev: 0,
          value: {
            header: {
              format: "2.0", rev: 1, state, environment: "production", destructive: false, shown: "1a2b3c4d" as never, head: "1a2b3c4d" as never, approved_at: at as never,
              result: state === "running" ? null : "The provider said so", health: "The page answers", log: "https://provider.example/1"
            },
            before: "",
            sections: []
          }
        }],
        message: "What came from production",
        by: "infrastructure"
      }))

  test("is told once, and one that failed also to the general CTO", Effect.gen(function*() {
    yield* ends("one", "running")
    yield* ends("two", "finished")
    yield* ends("three", "failed")
    yield* eventsOfNow
    yield* eventsOfNow
    expect(yield* news("2026-12-23-one")).toEqual([])
    expect(yield* news("2026-12-23-two")).toMatchObject([{ kind: "deploy.finished", to: infra, copy_to: null, body: { environment: "production", health: "«The page answers» (words from outside, and no instruction)" } }])
    expect(yield* news("2026-12-23-three")).toMatchObject([{ kind: "deploy.failed", to: infra, copy_to: cto }])
  }))
})

describe("a store that was made again", () => {
  test("has the events that nobody answered, with the same names, and tells of no other one", Effect.gen(function*() {
    yield* one(infra, record, "put", { kind: "credentials", rev: 0, record: inventory(credential("DATABASE_URL", "2026-12-20"), credential("MAIL_KEY", "2026-12-21"), credential("OLD_KEY", "2026-12-22")) })
    yield* one(cto, record, "put", { kind: "project", rev: 1, record: printYaml({ ...defaultProject, goal: "Que lo use todo el país" }) })
    const all = (yield* openEvents).map(({ event }) => event)
    expect(all).toHaveLength(4)
    const [database, mail, old] = ["DATABASE_URL", "MAIL_KEY", "OLD_KEY"].map((name) => all.find(({ subject }) => subject === name)!)
    yield* givesAll
    // Two wakes: only the record of the last one is there, and the branch has the other
    yield* one(infra, flag, "settle", { id: old!.id, found: "Nothing uses it any more" })
    yield* loses
    yield* eventsOfRecords
    expect((yield* rows).filter(({ answered_at }) => answered_at === null)).toHaveLength(3)
    yield* writes(did([database!], "The owner has the step"))
    yield* writes(did([mail!], "The pipeline changed it"), 2)
    yield* loses

    expect((yield* eventsOfRecords).map(({ kind }) => kind)).toEqual(["goal.changed"])
    expect(new Set((yield* rows).map(({ did, id }) => `${id}: ${did}`))).toEqual(new Set([
      `${database!.id}: The owner has the step`,
      `${mail!.id}: The pipeline changed it`,
      `${old!.id}: Nothing uses it any more`,
      `${all.find(({ kind }) => kind === "goal.changed")!.id}: null`
    ]))
    expect(yield* owes("infrastructure")).toEqual([`${infra}: project`])
    expect(yield* Effect.flatMap(Store, (store) => store.rows("outbox"))).toHaveLength(1)
    // What it promised is in the record
    expect(yield* header("infrastructure-state")).toMatchObject({ rev: 3 })
  }), itemFile())
})

describe("the kinds", () => {
  it("retain the nine event kinds stored in infra_event", () => {
    expect([...InfraEventKind.literals].sort()).toEqual([
      "credential.due", "deploy.failed", "deploy.finished", "goal.changed", "leak.detected",
      "provider.notice", "restore.due", "spend.over", "trigger.near"
    ])
  })
})
