import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { layerRecords } from "../../test/support/records.ts"
import { layerStore } from "../../test/support/store.ts"
import { startingRecords } from "../../test/support/world.ts"
import { deliverRow } from "../bus/deliver.ts"
import type { Caller } from "../core/program/caller.ts"
import { contracts } from "../core/program/contracts/index.ts"
import { runTool, toolsOfRole } from "../core/program/tool.ts"
import { askFile } from "../core/product/fixtures/files.ts"
import { Address, parseAddress, roleOf } from "../core/schema/address.ts"
import { DutyId, dutyId } from "../core/schema/duties.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { sha256 } from "../core/schema/hash.ts"
import { ChangeName, Commit, Line, teamRoles, Uuid } from "../core/schema/ids.ts"
import type { TeamRole } from "../core/schema/ids.ts"
import { genericKinds, programNotices } from "../core/schema/messages.ts"
import type { ChangeRow } from "../core/schema/tables/index.ts"
import { Sessions } from "../core/services/host.ts"
import { Records } from "../core/services/records.ts"
import { Stages } from "../core/services/stages.ts"
import { Store } from "../core/services/store.ts"
import { wordsFor } from "../dsh/supervisor/words.ts"
import pending from "./pending.ts"
import send from "./send.ts"

const uuid = (index: number) => Uuid.make(`0b5f3c52-6f6d-4f0e-9a39-${String(index).padStart(12, "0")}`)
const as = (address: string) => Address.make(address)

const architecture = (asked_by: string, state: string) => `---
format: "2.0"
rev: 1
state: ${state}
asked_by: ${asked_by}
items: []
must_hold: []
left_out: nothing
states: "no"
model: null
fresh_read: null
kind: change
points: []
stage: null
conditions: []
closes_door: null
takes_place_of: null
level: 1
signs: []
---
## Problem

What date an invoice has
`
const research = (asked_by: string, state: string) => `---
format: "2.0"
rev: 1
state: ${state}
asked_by: ${asked_by}
commit: 1a2b3c4d
group: ${uuid(900)}
decides: which one to use
known: nothing
enough: one source
model: any
---
## Question

Which one?

## Answer

This one.

## Sources

src/a:1

## Against

Nothing.
`
const runbook = `---
format: "2.0"
rev: 1
area: billing
cto: line-cto/web
schedule: null
---
Look at it.
`

/** Two lines so a writer can try the CTO of another line. */
const reading = (slug: string, scope: string, name: string) => ({
  [`pending/2026-12-20-read-${name}.md`]: `---
format: "2.0"
rev: 1
state: open
given_by: supervisor
given_at: "2026-12-20T10:00:00.000Z"
about: architecture/2026-12-20-${slug}
holder: reviewer/architecture/2026-12-20-${slug}/${scope}/2026-12-20-read-${name}
by: null
closed: null
---
Read it.
`
})
const files = {
  ...reading("dates", "fresh", "dates"),
  ...reading("bell", "fresh", "bell"),
  ...reading("bell", "whole", "whole"),
  ...reading("bell", "point-bell-twice", "point"),
  ...startingRecords({ lines: ["web", "app"] }),
  "architecture/adr/2026-12-20-dates.md": architecture("line-cto/web", "proposed"),
  "architecture/adr/2026-12-20-old.md": architecture("line-cto/web", "superseded"),
  "architecture/adr/2026-12-20-bell.md": architecture("line-cto/web", "proposed").replace("points: []", "points: [bell-twice]").replace("level: 1", "level: 2"),
  "research/2026-12-20-lib.md": research("writer/late", "asked"),
  "research/2026-12-20-done.md": research("writer/late", "answered"),
  "runbooks/billing.md": runbook,
  ...askFile("2026-12-20-menu", "¿Qué ve Ana?", { asked_by: "line-cto/web" }),
  ...askFile("2026-12-20-fecha", "¿Qué fecha?", { asked_by: "architect/2026-12-20-dates" }),
  "research/2026-12-20-zones.md": research("product/2026-12-20-fecha", "asked"),
  ...askFile("2026-12-20-vieja", "¿Qué veía?", { state: "answered" }, "Nada."),
  ...askFile("2026-12-20-ficha", "La ficha", { for: "sheet", state: "answered" }),
  "research/2026-12-20-recipes.md": research("product/2026-12-20-menu", "asked")
}

/** Only a review that passed up asks for the stage of its change: see src/core/stages/verdict.test.ts. */
const noStages = Layer.mock(Stages)({})
const layer = Layer.mergeAll(layerStore, layerRecords({ files }), noStages)
const layerOneLine = Layer.mergeAll(layerStore, layerRecords(), noStages)

const open = (name: string, more: Partial<ChangeRow> = {}) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("change", {
        name: ChangeName.make(name),
        item: null,
        line: Line.make("web"),
        kind: "fix",
        writer: as(`writer/${name}`),
        opened_base: Commit.make("1a2b3c4d"),
        into: null,
        swarm: false,
        state: "open",
        touches: [`src/${name}`],
        opened_at: tx.at,
        ended_at: null,
        ...more
      })))

/** `late`, and changes that touch its files, others, and none. */
const changes = Effect.gen(function*() {
  yield* open("late", { touches: ["src/dates", "src/late.ts"] })
  yield* open("near", { touches: ["src/dates/format.ts"] })
  yield* open("names", { touches: ["src/dates-old"] })
  yield* open("app-menu", { line: Line.make("app") })
  yield* open("ended", { state: "merged" })
  yield* open("small", { writer: as("line-cto/web") })
  yield* open("pages", { writer: as("documenter") })
})

interface More {
  readonly note?: boolean
  readonly reply_to?: Uuid
  readonly stop?: boolean
  readonly text?: string
  readonly requestId?: Uuid
}
/** The code, and the text without its end of line. */
const from = (who: string, to: string, { requestId, text = "what is it?", ...more }: More = {}) =>
  Effect.gen(function*() {
    const caller: Extract<Caller, { _tag: "Role" }> = {
      _tag: "Role",
      role: roleOf(as(who)) as TeamRole,
      address: who,
      session: "7"
    }
    const answer = yield* runTool(send, {
      word: "only",
      given: { address: to, text, ...more },
      caller,
      ...(requestId === undefined ? {} : { requestId })
    })
    const text_ = answer.text.trim()
    return { code: answer.code, text: text_, rule: /refused: ([a-z-]+)/.exec(text_)?.[1] ?? null }
  })

/** What the registered chat or a person at a terminal does. */
const fromOwner = (caller: Caller, to: string, more: Omit<More, "requestId"> = {}) =>
  send.run("only", { address: as(to), text: "what is it?", ...more }, { caller, requestId: uuid(999) }) as Effect.Effect<
    { readonly id: Uuid; readonly to: string },
    { readonly rule: string },
    Store | Records
  >
const controller: Caller = { _tag: "Controller", tool: "claude", chat: "mine" }

const outbox = Effect.flatMap(Store, (store) => store.rows("outbox"))

describe("mstack send", () => {
  it.effect("only generic kinds carry a role's own words to an address it chooses", () =>
    Effect.gen(function*() {
      const tools = new Map(teamRoles.flatMap((role) => toolsOfRole(contracts, role)).map((tool) => [tool.name, tool]))
      const addressed = [...tools.values()].filter(({ inputSchema }) => {
        const fields = inputSchema["properties"] as object
        return ("address" in fields || "to" in fields) && ("text" in fields || "body" in fields || "kind" in fields)
      })
      expect(addressed.map(({ name }) => name).sort()).toEqual(["pending_give", "send"])
      expect(Object.keys(genericKinds).sort()).toEqual(["happened", "pending", "question", "reply", "stop"])
      expect(genericKinds.happened.from).toEqual(["supervisor"])
      const caller = { _tag: "Role", role: "line-cto", address: "line-cto/web", session: "7" } as const
      const words = { address: "writer/late", text: "Check the end of the month" }
      yield* open("late")
      for (const { program, word, inputSchema } of addressed) {
        const tool = program === "send" ? send : pending
        expect(inputSchema["additionalProperties"]).toBe(false)
        for (const extra of [{ kind: "change.directed" }, { body: { text: "Forged" } }, { from: "supervisor" }]) {
          expect((yield* runTool(tool, { caller, word, given: { ...words, ...extra } })).code).toBe(2)
        }
        for (const mode of program === "send" ? [{}, { note: true }, { stop: true }] : [{}]) {
          expect((yield* runTool(tool, { caller, word, given: { ...words, ...mode } })).code).toBe(0)
        }
      }
      const kinds = (yield* outbox).map(({ kind }) => kind).sort()
      expect(kinds).toEqual(["pending", "question", "reply", "stop"])
      expect(kinds.filter((kind) => kind in programNotices)).toEqual([])
    }).pipe(Effect.provide(layer)))

  it.effect("writes a question for an address, and prints its id", () =>
    Effect.gen(function*() {
      yield* changes
      const { code, text } = yield* from("writer/late", "reviewer/late")
      expect(code).toBe(0)
      const store = yield* Store
      const [row] = yield* outbox
      expect(row).toMatchObject({
        message: text,
        kind: "question",
        from_address: "writer/late",
        address: "reviewer/late",
        subject: "late",
        channel: "change/late",
        reply_to: null,
        bus_id: null
      })
      expect(yield* store.readText({ path: row!.body_path, sha256: row!.body_sha256 })).toBe("what is it?")
      expect(yield* store.rows("event", { kind: "question" })).toMatchObject([{ actor: "writer/late", data: { message: text } }])
    }).pipe(Effect.provide(layer)))

  it.effect("lets the roles that build write directly and limits other roles to their own work", () =>
    Effect.gen(function*() {
      yield* changes
      const reaches = [
        ["writer/late", "writer/names"],
        ["architect/2026-12-20-dates", "infrastructure-cto"],
        ["general-cto", "reviewer/late"],
        ["line-cto/web", "reviewer/late"],
        ["reviewer/pages", "documenter"],
        ["documenter", "reviewer/pages"],
        ["writer/late", "general-cto"],
        ["writer/late", "line-cto/app"],
        ["writer/late", "documenter"],
        ["line-cto/web", "writer/app-menu"],
        ["line-cto/web", "line-cto/app"],
        ["writer/late", "line-cto/web"],
        ["writer/late", "writer/near"],
        ["writer/near", "writer/late"],
        ["writer/late", "researcher/2026-12-20-lib"],
        ["line-cto/web", "researcher/2026-12-20-lib"],
        ["architect/2026-12-20-dates", "researcher/2026-12-20-zones"],
        ["line-cto/web", "product/2026-12-20-fecha"],
        ["general-cto", "product/2026-12-20-menu"],
        ["general-cto", "reviewer/architecture/2026-12-20-bell/whole/2026-12-20-read-whole"],
        ["reviewer/late", "writer/late"],
        ["reviewer/late", "line-cto/web"],
        ["reviewer/small", "line-cto/web"],
        ["reviewer/pages", "general-cto"],
        ["line-cto/web", "general-cto"],
        ["line-cto/web", "writer/late"],
        ["line-cto/web", "architect/2026-12-20-dates"],
        ["line-cto/web", "operator/billing"],
        ["architect/2026-12-20-dates", "line-cto/web"],
        ["architect/2026-12-20-dates", "reviewer/architecture/2026-12-20-dates/fresh/2026-12-20-read-dates"],
        ["reviewer/architecture/2026-12-20-dates/fresh/2026-12-20-read-dates", "architect/2026-12-20-dates"],
        ["architect/2026-12-20-bell", "reviewer/architecture/2026-12-20-bell/point-bell-twice/2026-12-20-read-point"],
        ["architect/2026-12-20-bell", "reviewer/architecture/2026-12-20-bell/whole/2026-12-20-read-whole"],
        ["reviewer/architecture/2026-12-20-bell/point-bell-twice/2026-12-20-read-point", "architect/2026-12-20-bell"],
        ["line-cto/web", "reviewer/architecture/2026-12-20-bell/whole/2026-12-20-read-whole"],
        ["researcher/2026-12-20-lib", "writer/late"],
        ["operator/billing", "general-cto"],
        ["product/2026-12-20-menu", "line-cto/web"],
        ["product/2026-12-20-menu", "researcher/2026-12-20-recipes"],
        ["line-cto/web", "product/2026-12-20-menu"],
        ["researcher/2026-12-20-recipes", "product/2026-12-20-menu"],
        // The owner has it, and there is another round
        ["general-cto", "product/2026-12-20-ficha"],
        ["documenter", "general-cto"],
        ["general-cto", "controller"],
        ["general-cto", "writer/app-menu"],
        ["general-cto", "documenter"]
      ] as const
      const refused = [
        ["reviewer/late", "general-cto"],
        ["reviewer/pages", "line-cto/web"],
        ["reviewer/late", "writer/near"],
        ["researcher/2026-12-20-lib", "line-cto/web"],
        ["product/2026-12-20-menu", "general-cto"],
        ["product/2026-12-20-menu", "researcher/2026-12-20-lib"],
        ["reviewer/late", "architect/2026-12-20-dates"],
        ["reviewer/architecture/2026-12-20-bell/fresh/2026-12-20-read-bell", "reviewer/architecture/2026-12-20-dates/fresh/2026-12-20-read-dates"],
        ["researcher/2026-12-20-zones", "architect/2026-12-20-dates"],
        ["product/2026-12-20-fecha", "line-cto/web"],
        ["reviewer/architecture/2026-12-20-bell/whole/2026-12-20-read-whole", "general-cto"],
        // Nobody who reads one knows what another says
        ["reviewer/architecture/2026-12-20-bell/fresh/2026-12-20-read-bell", "reviewer/architecture/2026-12-20-bell/whole/2026-12-20-read-whole"],
        // The judge gets none of the reasoning, also when it asks for it
        ["writer/late", "writer/late"],
        ["writer/ended", "general-cto"],
        ["writer/late", "controller"],
        ["line-cto/web", "controller"],
        ["product/2026-12-20-menu", "controller"]
      ] as const
      for (const [who, to] of reaches) expect([who, to, (yield* from(who, to)).code]).toEqual([who, to, 0])
      for (const [who, to] of refused) expect([who, to, (yield* from(who, to)).rule]).toEqual([who, to, "not-your-address"])
      expect(yield* outbox).toHaveLength(reaches.length)
      expect((yield* fromOwner(controller, "general-cto")).to).toBe("general-cto")
      for (const to of ["writer/late", "line-cto/web", "product/2026-12-20-menu", "controller"]) {
        expect(yield* Effect.flip(fromOwner(controller, to))).toMatchObject({ rule: "not-your-address" })
      }
    }).pipe(Effect.provide(layer)))

  it.effect("lets each of the six roles that build write to the other five", () =>
    Effect.gen(function*() {
      yield* changes
      const builders = ["general-cto", "line-cto/app", "infrastructure-cto", "writer/late", "architect/2026-12-20-dates", "documenter"]
      for (const who of builders) {
        for (const to of builders) {
          if (who !== to) expect([who, to, (yield* from(who, to)).code]).toEqual([who, to, 0])
        }
      }
    }).pipe(Effect.provide(layer)))

  for (const [one, other] of [
    ["researcher/2026-12-20-lib", "writer/names"],
    ["writer/late", "reviewer/architecture/2026-12-20-bell/whole/2026-12-20-read-whole"],
    ["writer/late", "reviewer/names"],
    ["writer/late", "product/2026-12-20-menu"],
    ["writer/late", "operator/billing"]
  ] as const) {
    it.effect(`refuses messages between ${one} and ${other}`, () =>
      Effect.gen(function*() {
        yield* changes
        expect((yield* from(one, other)).rule).toBe("not-your-address")
        expect((yield* from(other, one)).rule).toBe("not-your-address")
        expect(yield* outbox).toEqual([])
      }).pipe(Effect.provide(layer)))
  }

  it.effect("refuses an address where nobody is", () =>
    Effect.gen(function*() {
      yield* changes
      const nobody = [
        ["writer/none", "there is no change"],
        ["writer/ended", "is merged"],
        ["reviewer/ended", "is merged"],
        ["writer/small", "line-cto/web writes"],
        ["line-cto/none", "no line"],
        ["architect/2026-12-20-none", "there is no architecture"],
        ["architect/2026-12-20-old", "is superseded"],
        ["reviewer/architecture/2026-12-20-old", "is superseded"],
        ["reviewer/architecture/2026-12-20-dates/whole", "No reading waits"],
        ["reviewer/architecture/2026-12-20-bell/other", "No reading waits"],
        ["researcher/2026-12-20-none", "there is no question"],
        ["researcher/2026-12-20-done", "is answered"],
        ["operator/none", "no runbook"],
        ["product/2026-12-20-none", "nothing was asked"],
        ["product/2026-12-20-vieja", "is answered"]
      ] as const
      for (const [to, why] of nobody) {
        const { code, rule, text } = yield* from("general-cto", to)
        expect([to, code, rule]).toEqual([to, 1, "no-such-address"])
        expect(text).toContain(why)
      }
      expect(yield* outbox).toEqual([])
    }).pipe(Effect.provide(layer)))

  it.effect("in a project of one line, writers reach both CTOs and the line CTO reaches infrastructure", () =>
    Effect.gen(function*() {
      yield* changes
      expect((yield* from("writer/late", "line-cto/web")).code).toBe(0)
      expect((yield* from("writer/late", "general-cto")).code).toBe(0)
      expect((yield* from("line-cto/web", "infrastructure-cto")).code).toBe(0)
      expect((yield* from("general-cto", "line-cto/infrastructure")).rule).toBe("no-such-address")
    }).pipe(Effect.provide(layerOneLine)))

  it.effect("refuses an empty text, one that is too long, and one with a key", () =>
    Effect.gen(function*() {
      yield* changes
      const rule = (text: string) => Effect.map(from("writer/late", "reviewer/late", { text }), (answer) => answer.rule)
      expect(yield* rule(" \n")).toBe("empty-text")
      expect(yield* rule("x".repeat(8001))).toBe("message-too-long")
      expect(yield* rule(`use ghp_${"a1".repeat(18)}`)).toBe("no-key")
      expect((yield* from("writer/late", "reviewer/late", { text: "x".repeat(8000) })).code).toBe(0)
    }).pipe(Effect.provide(layer)))

  it.effect("ignores a migration intent left in an old store", () =>
    Effect.gen(function*() {
      yield* changes
      const store = yield* Store
      const id = yield* store.transaction((tx) => tx.intend({ kind: "migrate", subject: "project", data: {} }))
      expect(yield* store.row("intent", { id })).toMatchObject({ kind: "migrate", done_at: null })
      expect((yield* from("writer/late", "reviewer/late")).code).toBe(0)
    }).pipe(Effect.provide(layer)))
})

describe("mstack send --note", () => {
  it.effect("wakes the receiver with the text and waits for no reply", () =>
    Effect.gen(function*() {
      yield* changes
      const text = "The dates are in UTC."
      const sent = yield* from("writer/late", "writer/names", { note: true, text })
      expect(sent.code).toBe(0)
      const store = yield* Store
      const [row] = yield* outbox
      yield* store.transaction((tx) => deliverRow(tx, row!))
      const waiting = yield* store.rows("inbox", { address: as("writer/names"), state: "waiting" })
      expect(waiting).toMatchObject([{ message: sent.text, kind: "reply", from_address: "writer/late", reply_to: null, wakes: "yes" }])
      const words = yield* wordsFor(uuid(1), waiting).pipe(Effect.provide(Layer.mock(Sessions)({ find: () => Effect.succeed(new Map()) })))
      expect(words).toEqual([{ id: sent.text, text: expect.stringContaining(text) }])
      expect((yield* from("writer/names", "writer/late", { reply_to: Uuid.make(sent.text) })).rule).toBe("no-such-message")
    }).pipe(Effect.provide(layer)))

  it.effect("cannot be a reply or a stop, or reach a forbidden address", () =>
    Effect.gen(function*() {
      yield* changes
      expect((yield* from("line-cto/web", "writer/late", { note: true, reply_to: uuid(1) })).code).toBe(2)
      expect((yield* from("line-cto/web", "writer/late", { note: true, stop: true })).code).toBe(2)
      expect((yield* from("writer/late", "controller", { note: true })).rule).toBe("not-your-address")
      expect(yield* outbox).toEqual([])
    }).pipe(Effect.provide(layer)))
})

describe("mstack send --stop", () => {
  it.effect("is of the CTOs and the controller, for who works for them", () =>
    Effect.gen(function*() {
      yield* changes
      expect((yield* from("line-cto/web", "writer/late", { stop: true, text: "wrong base" })).code).toBe(0)
      expect((yield* from("line-cto/web", "researcher/2026-12-20-lib", { stop: true })).code).toBe(0)
      expect((yield* from("general-cto", "writer/app-menu", { stop: true })).code).toBe(0)
      yield* fromOwner(controller, "writer/late", { stop: true })
      expect((yield* outbox).map(({ channel, kind, wakes }) => [kind, wakes, channel]).sort()).toEqual([
        ["stop", "enters", "change/app-menu"],
        ["stop", "enters", "change/late"],
        ["stop", "enters", "owner"],
        ["stop", "enters", "project"]
      ])
      for (const who of ["writer/late", "reviewer/late", "documenter", "operator/billing"]) {
        expect((yield* from(who, "general-cto", { stop: true })).rule).toBe("stop-not-yours")
      }
      for (const to of ["general-cto", "writer/app-menu", "line-cto/web"]) {
        expect((yield* from("line-cto/web", to, { stop: true })).rule).toBe("not-your-address")
      }
      expect((yield* from("general-cto", "controller", { stop: true })).rule).toBe("not-your-address")
      expect((yield* from("line-cto/web", "writer/late", { stop: true, reply_to: uuid(1) })).code).toBe(2)
    }).pipe(Effect.provide(layer)))
})

describe("mstack send --reply-to", () => {
  it.effect("answers who asked, in its thread", () =>
    Effect.gen(function*() {
      yield* changes
      const { text: question } = yield* from("general-cto", "writer/late")
      const { code, text } = yield* from("writer/late", "general-cto", { reply_to: Uuid.make(question), text: "this" })
      expect(code).toBe(0)
      expect((yield* outbox).find(({ message }) => message === text)).toMatchObject({
        kind: "reply",
        reply_to: question,
        channel: "change/late",
        subject: "late"
      })
      const { id } = yield* fromOwner({ _tag: "Owner", inputIsTerminal: true }, "general-cto")
      const back = yield* from("general-cto", "controller", { reply_to: id })
      expect((yield* outbox).find(({ message }) => message === back.text)).toMatchObject({ address: "controller", channel: "owner" })
    }).pipe(Effect.provide(layer)))

  it.effect("refuses a message that is not there, of somebody else, or that waits for no reply", () =>
    Effect.gen(function*() {
      yield* changes
      const { text: question } = yield* from("general-cto", "writer/late")
      const { text: reply } = yield* from("writer/late", "general-cto", { reply_to: Uuid.make(question) })
      const rules = [
        yield* from("writer/late", "general-cto", { reply_to: uuid(1) }),
        yield* from("writer/near", "general-cto", { reply_to: Uuid.make(question) }),
        yield* from("writer/late", "reviewer/late", { reply_to: Uuid.make(question) }),
        yield* from("general-cto", "writer/late", { reply_to: Uuid.make(reply) })
      ]
      expect(rules.map(({ rule }) => rule)).toEqual(Array.from({ length: 4 }, () => "no-such-message"))
      expect(yield* outbox).toHaveLength(2)
    }).pipe(Effect.provide(layer)))

  it.effect("gives again what passed up, once", () =>
    Effect.gen(function*() {
      yield* changes
      const store = yield* Store
      const to = as("architect/2026-12-20-dates")
      const { architecture: subject } = parseAddress(to) as { readonly architecture: string }
      const duty = dutyId({ kind: "pending", subject, address: to })
      const other = DutyId.make("research:2026-12-20-lib:researcher/2026-12-20-lib")
      const passUp = store.transaction((tx) =>
        Effect.gen(function*() {
          for (const one of [duty, other]) {
            yield* tx.put("duty_state", {
              duty: one,
              revision: sha256("a"),
              since: tx.at,
              given: 0,
              attempt: 3,
              waits_for: "cto",
              waits_since: tx.at,
              passed_to: as("line-cto/web")
            })
          }
          return yield* tx.send({
            kind: "duty.escalated",
            from: "supervisor",
            to: as("line-cto/web"),
            subject,
            body: { owed: "the architecture", by: to, attempts: ["nothing"], again: "mstack send" }
          })
        })
      )
      const escalated = yield* passUp
      expect((yield* from("line-cto/web", "writer/late", { reply_to: escalated })).rule).toBe("no-such-message")
      expect(yield* store.rows("duty_state", { given: { not: 0 } })).toEqual([])
      const again = yield* from("line-cto/web", to, { reply_to: escalated, text: "with two options" })
      expect(again.code).toBe(0)
      expect(yield* store.row("duty_state", { duty })).toMatchObject({ given: 1, attempt: 0, waits_for: "cto", waits_since: new Date(0).toISOString(), passed_to: null })
      expect(yield* store.row("duty_state", { duty: other })).toMatchObject({ given: 0, attempt: 3, passed_to: "line-cto/web" })
      expect((yield* outbox).find(({ message }) => message === again.text)).toMatchObject({ kind: "reply", reply_to: escalated, subject })
      expect((yield* from("line-cto/web", to, { reply_to: escalated })).rule).toBe("no-such-message")
      expect(yield* store.row("duty_state", { duty })).toMatchObject({ given: 1 })
    }).pipe(Effect.provide(layer)))

  it.effect("gives nothing again when its reply is not kept, and two replies at once are one", () =>
    Effect.gen(function*() {
      yield* changes
      const store = yield* Store
      const to = as("architect/2026-12-20-dates")
      const { architecture: subject } = parseAddress(to) as { readonly architecture: string }
      const duty = dutyId({ kind: "pending", subject, address: to })
      const escalated = yield* store.transaction((tx) =>
        Effect.andThen(
          tx.insert("duty_state", { duty, revision: sha256("a"), since: tx.at, given: 0, attempt: 3, waits_for: null, waits_since: null, passed_to: as("line-cto/web") }),
          tx.send({ kind: "duty.escalated", from: "supervisor", to: as("line-cto/web"), subject, body: { owed: "the architecture", by: to, attempts: [], again: "mstack send" } })
        ))
      const passed = yield* store.row("duty_state", { duty })
      // It dies when it writes the message
      const cut = Layer.succeed(Store, {
        ...store,
        transaction: (body) => store.transaction((tx) => body({ ...tx, send: () => Effect.fail(new Unavailable({ needs: "the store", says: "it was cut" })) }))
      })
      expect((yield* from("line-cto/web", to, { reply_to: escalated }).pipe(Effect.provide(cut))).code).toBe(3)
      expect(yield* store.row("duty_state", { duty })).toEqual(passed)
      const both = yield* Effect.all([1, 2].map(() => from("line-cto/web", to, { reply_to: escalated })), { concurrency: 2 })
      expect(both.map(({ code }) => code).sort()).toEqual([0, 1])
      expect(yield* store.row("duty_state", { duty })).toMatchObject({ given: 1 })
    }).pipe(Effect.provide(layer)))
})

describe("a call that is repeated", () => {
  it.effect("sends one message, and gives its id again", () =>
    Effect.gen(function*() {
      yield* changes
      const first = yield* from("writer/late", "reviewer/late", { requestId: uuid(1) })
      expect(first.code).toBe(0)
      expect(yield* from("writer/late", "reviewer/late", { requestId: uuid(1) })).toEqual(first)
      const both = yield* Effect.all([2, 2].map((id) => from("writer/late", "reviewer/late", { requestId: uuid(id) })), { concurrency: 2 })
      expect(both[0]).toEqual(both[1])
      expect(yield* outbox).toHaveLength(2)
    }).pipe(Effect.provide(layer)))
})
