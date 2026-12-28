import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../test/support/clock.ts"
import { RecordFiles } from "../../test/support/records.ts"
import { finishIntent } from "../core/owner/index.ts"
import { printYaml } from "../core/schema/codec.ts"
import { Uuid } from "../core/schema/ids.ts"
import { Records } from "../core/services/records.ts"
import { Store } from "../core/services/store.ts"
import { act, actOnce, chat, desk, fileOf, generalCto, itemFile, messages, refusal, requestFile } from "./owner-side/fixtures/desk.ts"
import inbox from "./inbox.ts"
import request from "./request.ts"

const id = "2026-12-20-facturas"
const path = `requests/${id}.md`
const uuid = (digit: number) => Uuid.make(`00000000-0000-4000-8000-00000000000${digit}`)
const cto = { caller: generalCto }
const stateOf = (name: string) => Effect.map((Effect.flatMap(Records, (records) => records.get("request", name))), ({ value }) => value.header)

describe("the risk of a request", () => {
  it.effect("keeps extra fields after the known ones when it rewrites the request", () => {
    const more = { zeta: { pair: [null, 2] }, alpha: false }
    return Effect.gen(function*() {
      yield* setClock()
      yield* actOnce(request, "take", { id, risk: "High" }, cto)
      const { text, value } = yield* (yield* Records).get("request", id)
      expect(value.header).toMatchObject({ ...more, rev: 2, risk: "High" })
      expect(text).toContain(printYaml(more) + "---\n")
    }).pipe(Effect.provide(desk({ [path]: requestFile({ ...more, state: "taken", items: ["WEB-1"] }) })))
  })

  it.effect("lets the general CTO classify, add items and reclassify without changing the items", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect((yield* stateOf(id)).risk).toBeUndefined()
      expect(yield* refusal(request, "take", { id, risk: "Low" }, cto)).toBe("request-items")
      yield* actOnce(request, "take", { id, items: ["WEB-1"], risk: "Low" }, cto)
      expect((yield* stateOf(id)).risk).toBe("Low")
      yield* actOnce(request, "take", { id, items: ["WEB-2"] }, cto)
      expect((yield* stateOf(id)).risk).toBe("Low")
      yield* actOnce(request, "take", { id, items: ["WEB-1"], risk: "Medium" }, cto)
      expect((yield* stateOf(id)).risk).toBe("Medium")
      yield* actOnce(request, "take", { id, risk: "High" }, cto)
      expect(yield* stateOf(id)).toMatchObject({ risk: "High", items: ["WEB-1", "WEB-2"] })
      const { commits } = yield* RecordFiles
      const before = commits.length
      yield* actOnce(request, "take", { id, risk: "High" }, cto)
      expect(commits).toHaveLength(before)
      expect(yield* (yield* Records).decisionLog).toMatchObject([
        { actor: "general-cto", subject: id, decision: "risk Low -> Medium", evidence: `risk=Medium ${path}` },
        { actor: "general-cto", subject: id, decision: "risk Medium -> High", evidence: `risk=High ${path}` }
      ])
    }).pipe(Effect.provide(desk({
      [path]: requestFile({ state: "confirmed" }),
      "backlog/WEB-1.md": itemFile("WEB-1"),
      "backlog/WEB-2.md": itemFile("WEB-2")
    }))))

  it.effect("the first classification of a taken request adds no decision", () =>
    Effect.gen(function*() {
      yield* actOnce(request, "take", { id, risk: "Low" }, cto)
      expect((yield* stateOf(id)).risk).toBe("Low")
      expect(yield* (yield* Records).decisionLog).toEqual([])
    }).pipe(Effect.provide(desk({ [path]: requestFile({ state: "taken", items: ["WEB-1"] }) }))))

  it.effect("logs a change from the last classification made before the request had a risk field", () =>
    Effect.gen(function*() {
      expect((yield* stateOf(id)).risk).toBeUndefined()
      yield* actOnce(request, "take", { id, risk: "High" }, cto)
      expect((yield* stateOf(id)).risk).toBe("High")
      const log = yield* (yield* Records).decisionLog
      expect(log).toHaveLength(3)
      expect(log.at(-1)).toMatchObject({ actor: "general-cto", subject: id, decision: "risk Low -> High", evidence: `risk=High ${path}` })
    }).pipe(Effect.provide(desk({
      [path]: requestFile({ state: "taken", items: ["WEB-1"] }),
      "decision-log.tsv": [
        "at\tactor\tsubject\tdecision\twhy\tevidence",
        `2026-12-21T10:00:00Z\tgeneral-cto\t${id}\tDates\t\trisk=Medium`,
        `2026-12-21T11:00:00Z\tgeneral-cto\t${id}\tRiesgo: bajo\t\tDates`,
        ""
      ].join("\n")
    }))))

  it.effect("refuses other risk classes, other callers and every other form", () =>
    Effect.gen(function*() {
      const given = { id, risk: "Low" }
      expect(yield* refusal(request, "take", { ...given, items: ["WEB-1"] })).toBe("not-yours")
      expect(yield* Effect.flip(actOnce(request, "take", { id, risk: "Minor" }, cto))).toMatchObject({ _tag: "Misused" })
      for (const [word, fields] of [
        ["draft", { text: "Algo" }], ["confirm", { text: "hash" }], ["withdraw", {}], ["accept", {}], ["return", { tried: "Algo" }], ["done", {}]
      ] as const) {
        const error = yield* Effect.flip(actOnce(request, word, { ...given, ...fields }, word === "done" ? cto : {}))
        expect(error).toMatchObject({ _tag: "Misused", says: expect.stringContaining("risk") })
      }
      expect((yield* RecordFiles).commits).toEqual([])
    }).pipe(Effect.provide(desk())))
})

describe("a request", () => {
  it.effect("goes from draft to accepted, and comes back once on the way", () =>
    Effect.gen(function*() {
      yield* setClock()
      const text = "Quiero que cada factura salga con su fecha.\n\nSe ve al abrir una factura nueva."
      const draft = yield* actOnce(request, "draft", { text })
      expect(draft["id"]).toBe("2026-12-23-quiero-que-cada-factura-salga")
      expect(draft).toMatchObject({ text, limit: null })
      const name = draft["id"] as string
      expect(yield* messages).toEqual([])

      const confirmed = yield* actOnce(request, "confirm", { id: name, text: draft["hash"] })
      expect(confirmed["state"]).toBe("confirmed")
      expect(yield* messages).toMatchObject([{ kind: "request.confirmed", address: "general-cto" }])

      expect(yield* actOnce(request, "take", { id: name, items: ["WEB-1"] }, cto)).toEqual({ id: name, state: "taken", items: ["WEB-1"] })
      expect(yield* fileOf("backlog/WEB-1.md")).toContain(`request: ${name}`)
      expect(yield* refusal(request, "done", { id: name, evidence: ["se abrió: tiene fecha"] }, cto)).toBe("items-not-done")
      yield* finishItem("WEB-1")

      yield* actOnce(request, "done", { id: name, evidence: ["se abrió la 1: tiene fecha"] }, cto)
      expect(yield* actOnce(request, "return", { id: name, tried: "Abrí la 2 y no tiene fecha" })).toMatchObject({ state: "taken" })
      expect(yield* stateOf(name)).toMatchObject({ state: "taken", evidence: null, tried: "Abrí la 2 y no tiene fecha" })

      yield* actOnce(request, "done", { id: name, evidence: ["se abrieron la 1 y la 2: tienen fecha"] }, cto)
      expect(yield* actOnce(request, "accept", { id: name, tried: "Abrí las dos y tienen fecha" })).toMatchObject({ state: "accepted" })
      expect(yield* stateOf(name)).toMatchObject({ state: "accepted", tried: "Abrí las dos y tienen fecha" })

      const store = yield* Store
      const events = yield* store.rows("event", { subject: name }, { order: ["seq"] })
      expect(events.map(({ kind }) => kind)).toEqual([
        "request.confirmed",
        "request.done",
        "request.returned",
        "request.done",
        "request.accepted"
      ])
      expect(events.at(-1)!.data).toEqual({ request: name })
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1", { state: "proposed" }) }))))

  it.effect("is finished and accepted with no more than its id", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* actOnce(request, "done", { id }, cto)
      const [its] = yield* act(inbox, "only", {})
      expect(its).toMatchObject({ class: "request-done" })
      expect(yield* actOnce(request, "accept", { id })).toMatchObject({ state: "accepted" })
      expect(yield* stateOf(id)).toMatchObject({ evidence: null, tried: null })
    }).pipe(Effect.provide(desk({ [path]: requestFile({ state: "taken", items: ["WEB-1"] }), "backlog/WEB-1.md": itemFile("WEB-1", { state: "done", request: id }) }))))

  it.effect("that is taken is withdrawn, and the general CTO is told", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* actOnce(request, "withdraw", { id })).toMatchObject({ state: "withdrawn" })
      expect(yield* messages).toMatchObject([{ kind: "stop", address: "general-cto", subject: id }])
      expect(yield* refusal(request, "confirm", { id, text: "otro" })).toBe("already-taken")
    }).pipe(Effect.provide(desk({ [path]: requestFile({ state: "taken", items: ["WEB-1"] }) }))))

  it.effect("waits again when it is finished again with the same evidence, also if the chat had seen it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const evidence = ["se abrió la 1: tiene fecha"]
      const shown = Effect.flatMap(Store, (store) => store.rows("shown", { item: `request/${id}` }))
      yield* actOnce(request, "done", { id, evidence }, cto)
      const [one] = yield* act(inbox, "only", {})
      yield* act(inbox, "only", { shown: one!["mark"] })
      expect(yield* shown).toHaveLength(1)
      yield* actOnce(request, "return", { id, tried: "Abrí la 2 y no tiene fecha" })
      yield* actOnce(request, "done", { id, evidence }, cto)
      expect(yield* shown).toEqual([])
      expect((yield* act(inbox, "only", {})).map(({ mark }) => mark)).toContain(one!["mark"])
    }).pipe(Effect.provide(desk({
      [path]: requestFile({ state: "taken", items: ["WEB-1"] }),
      "backlog/WEB-1.md": itemFile("WEB-1", { state: "done" })
    }))))

  it.effect("keeps two drafts apart, and the same one once", () =>
    Effect.gen(function*() {
      yield* setClock()
      const first = yield* actOnce(request, "draft", { text: "Facturas" })
      expect(yield* actOnce(request, "draft", { text: "Facturas" })).toEqual(first)
      expect((yield* actOnce(request, "draft", { text: "Facturas\n\nCon fecha" }))["id"]).toBe(`${first["id"]}-2`)
    }).pipe(Effect.provide(desk())))

  it.effect("keeps the whole text, with its headings and what a shell would change", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { id: name } = yield* actOnce(request, "draft", { text: "# Cobrar\n\nQue cobre $1500 y `esto`.\n\n## Cómo se ve\n\nSale $HOME.\n" })
      const kept = yield* fileOf(`requests/${name}.md`)
      expect(kept).toContain("# Cobrar\n\n## Pedido\n\n### Cobrar\n\nQue cobre $1500 y `esto`.\n\n")
      expect(kept).toContain("Sale $HOME.")
    }).pipe(Effect.provide(desk())))
})

const finishItem = (name: string) =>
  Effect.flatMap(Records, (records) =>
    Effect.flatMap(records.get("backlog", name), ({ value }) =>
      records.write({
        records: [{ kind: "backlog", id: name, rev: value.header.rev, value: { ...value, header: { ...value.header, state: "done" } } }],
        message: "Finish it",
        by: "merge"
      })))

describe("a limit", () => {
  const limit = { words: "de noche no", not_between: ["22:00", "08:00"] }

  it.effect("has the hour of the owner, is said in their language, and is part of what is confirmed", () =>
    Effect.gen(function*() {
      yield* setClock()
      const without = yield* actOnce(request, "draft", { id, text: "" })
      const draft = yield* actOnce(request, "draft", { id, text: "", limit })
      expect(draft["limit"]).toBe("no trabaja entre las 22:00 y las 8:00.")
      expect(draft["hash"]).not.toBe(without["hash"])
      expect(yield* refusal(request, "confirm", { id, text: without["hash"] })).toBe("text-changed")
      yield* actOnce(request, "confirm", { id, text: draft["hash"] })
      expect(yield* stateOf(id)).toMatchObject({
        state: "confirmed",
        limit: { words: "de noche no", not_between: ["22:00", "08:00"], time_zone: "America/Argentina/Buenos_Aires", until_used_percent: null }
      })
    }).pipe(Effect.provide(desk({ [path]: requestFile() }))))

  it.effect("changes on a request that goes on, and is taken out, each with the owner's yes", () =>
    Effect.gen(function*() {
      yield* setClock()
      const more = yield* actOnce(request, "draft", { id, text: "", limit: { words: "ni de tarde", not_between: ["13:00", "08:00"] } })
      expect(yield* stateOf(id)).toMatchObject({ state: "taken", limit: null, limit_draft: { not_between: ["13:00", "08:00"] } })
      yield* actOnce(request, "confirm", { id, text: more["hash"] })
      expect(yield* stateOf(id)).toMatchObject({ state: "taken", limit: { not_between: ["13:00", "08:00"] }, limit_draft: null })

      const none = yield* actOnce(request, "draft", { id, text: "", limit: null })
      expect((yield* stateOf(id)).limit).not.toBeNull()
      yield* actOnce(request, "confirm", { id, text: none["hash"] })
      expect((yield* stateOf(id)).limit).toBeNull()
      // An old yes never puts a limit back
      expect(yield* refusal(request, "confirm", { id, text: more["hash"] })).toBe("already-taken")
      expect(yield* messages).toEqual([])
    }).pipe(Effect.provide(desk({ [path]: requestFile({ state: "taken", items: ["WEB-1"] }) }))))
})

describe("what a request refuses", () => {
  const files = (state: string, more: object = {}) => desk({ [path]: requestFile({ state, ...more }) })

  it.effect("no-such-request: every step", () =>
    Effect.gen(function*() {
      const missing = { id: "2026-01-01-nada" }
      expect(yield* refusal(request, "draft", { ...missing, text: "x" })).toBe("no-such-request")
      expect(yield* refusal(request, "confirm", { ...missing, text: "x" })).toBe("no-such-request")
      expect(yield* refusal(request, "withdraw", missing)).toBe("no-such-request")
      expect(yield* refusal(request, "accept", { ...missing, tried: "x" })).toBe("no-such-request")
      expect(yield* refusal(request, "return", { ...missing, tried: "x" })).toBe("no-such-request")
      expect(yield* refusal(request, "take", { ...missing, items: ["WEB-1"] }, cto)).toBe("no-such-request")
      expect(yield* refusal(request, "done", { ...missing, evidence: ["x"] }, cto)).toBe("no-such-request")
    }).pipe(Effect.provide(desk())))

  it.effect("request-text, request-limit and no-key: a draft that cannot be kept", () =>
    Effect.gen(function*() {
      expect(yield* refusal(request, "draft", { text: " \n" })).toBe("request-text")
      const limits = [
        { words: "poco" },
        { words: "x", not_between: ["25:00", "08:00"] },
        { words: "x", not_between: ["08:00", "08:00"] },
        { words: "x", until_used_percent: 0 }
      ]
      for (const limit of limits) expect(yield* refusal(request, "draft", { text: "Algo", limit })).toBe("request-limit")
      expect(yield* refusal(request, "draft", { text: `Usa ghp_${"a1B2".repeat(9)}` })).toBe("no-key")
      expect((yield* RecordFiles).commits).toEqual([])
      expect(yield* (yield* Store).rows("intent")).toEqual([])
    }).pipe(Effect.provide(desk())))

  it.effect("already-taken: another text for one that goes on", () =>
    Effect.gen(function*() {
      expect(yield* refusal(request, "draft", { id, text: "Otra cosa" })).toBe("already-taken")
      expect(yield* refusal(request, "confirm", { id, text: "otro" })).toBe("already-taken")
    }).pipe(Effect.provide(files("taken"))))

  it.effect("not-done: accepting what is not finished", () =>
    Effect.gen(function*() {
      expect(yield* refusal(request, "accept", { id, tried: "lo abrí" })).toBe("not-done")
      expect(yield* refusal(request, "return", { id, tried: "lo abrí" })).toBe("not-done")
    }).pipe(Effect.provide(files("taken"))))

  it.effect("not-confirmed, request-items and no-such-item: taking it", () =>
    Effect.gen(function*() {
      expect(yield* refusal(request, "take", { id: "2026-12-21-borrador", items: ["WEB-5"] }, cto)).toBe("not-confirmed")
      expect(yield* refusal(request, "take", { id, items: [] }, cto)).toBe("request-items")
      expect(yield* refusal(request, "take", { id, items: ["WEB-9"] }, cto)).toBe("no-such-item")
      expect(yield* refusal(request, "take", { id, items: ["nada"] }, cto)).toBe("no-such-item")
      expect((yield* stateOf(id)).state).toBe("confirmed")
    }).pipe(Effect.provide(desk({
      [path]: requestFile({ state: "confirmed" }),
      "requests/2026-12-21-borrador.md": requestFile(),
      "backlog/WEB-5.md": itemFile("WEB-5", { state: "proposed" })
    }))))

  it.effect("not-taken and items-not-done: finishing it", () =>
    Effect.gen(function*() {
      expect(yield* refusal(request, "done", { id: "2026-12-21-otro", evidence: ["x"] }, cto)).toBe("not-taken")
      expect(yield* refusal(request, "done", { id, evidence: ["x"] }, cto)).toBe("items-not-done")
    }).pipe(Effect.provide(desk({
      [path]: requestFile({ state: "taken", items: ["WEB-1"] }),
      "requests/2026-12-21-otro.md": requestFile({ state: "confirmed" }),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: id })
    }))))

  it.effect("not-yours: another chat confirms nothing, and the controller takes nothing", () =>
    Effect.gen(function*() {
      expect(yield* refusal(request, "confirm", { id, text: "x" }, { caller: chat })).toBe("not-yours")
      expect(yield* refusal(request, "take", { id, items: ["WEB-1"] })).toBe("not-yours")
    }).pipe(Effect.provide(files("draft"))))
})

describe("a step that is said twice or that died in the middle", () => {
  it.effect("sends one message, whoever repeats it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { hash } = yield* actOnce(request, "draft", { id, text: "" })
      const given = { id, text: hash }
      const first = yield* act(request, "confirm", given, { id: uuid(1) })
      expect(yield* act(request, "confirm", given, { id: uuid(1) })).toEqual(first)
      expect(yield* actOnce(request, "confirm", given)).toMatchObject({ state: "confirmed" })
      expect(yield* messages).toHaveLength(1)
    }).pipe(Effect.provide(desk({ [path]: requestFile() }))))

  it.effect("sends one message when two say it at once", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { hash } = yield* actOnce(request, "draft", { id, text: "" })
      const both = [1, 2, 3].map(() => actOnce(request, "confirm", { id, text: hash }))
      expect((yield* Effect.all(both, { concurrency: "unbounded" })).map(({ state }) => state)).toEqual(["confirmed", "confirmed", "confirmed"])
      expect(yield* messages).toHaveLength(1)
      expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(desk({ [path]: requestFile() }))))

  /** Dies after the intent (`records: false`), or after the records are written. */
  const dieIn = (records: boolean) =>
    Effect.gen(function*() {
      const { hash } = yield* actOnce(request, "draft", { id, text: "" })
      const real = yield* Records
      const dies = Records.of({
        ...real,
        write: (what) => Effect.andThen(records ? real.write(what) : Effect.void, Effect.die("the power went out"))
      })
      yield* Effect.exit(actOnce(request, "confirm", { id, text: hash }).pipe(Effect.provideService(Records, dies)))
      expect(yield* messages).toEqual([])
      expect((yield* stateOf(id)).state).toBe(records ? "confirmed" : "draft")
      const [left] = yield* (yield* Store).rows("intent", { done_at: null })
      return { hash, left: left! }
    })

  for (const records of [false, true]) {
    const where = records ? "after the records" : "before the records"
    it.effect(`goes on when it is repeated, and it died ${where}`, () =>
      Effect.gen(function*() {
        yield* setClock()
        const { hash } = yield* dieIn(records)
        expect(yield* actOnce(request, "confirm", { id, text: hash })).toMatchObject({ state: "confirmed" })
        expect(yield* messages).toHaveLength(1)
        expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
      }).pipe(Effect.provide(desk({ [path]: requestFile() }))))

    it.effect(`is finished by the supervisor, and it died ${where}`, () =>
      Effect.gen(function*() {
        yield* setClock()
        const { left } = yield* dieIn(records)
        expect(yield* finishIntent(left)).toBe(true)
        expect(yield* finishIntent(left)).toBe(true)
        expect((yield* stateOf(id)).state).toBe("confirmed")
        expect(yield* messages).toHaveLength(1)
      }).pipe(Effect.provide(desk({ [path]: requestFile() }))))
  }

  it.effect("does nothing of an intent whose request was changed by another before it was written", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { left } = yield* dieIn(false)
      const records = yield* Records
      const { value } = yield* records.get("request", id)
      yield* records.write({
        records: [{ kind: "request", id, rev: value.header.rev, value: { ...value, header: { ...value.header, state: "withdrawn" } } }],
        message: "Withdraw it",
        by: "controller"
      })
      expect(yield* finishIntent(left)).toBe(false)
      expect(yield* messages).toEqual([])
      expect((yield* stateOf(id)).state).toBe("withdrawn")
    }).pipe(Effect.provide(desk({ [path]: requestFile() }))))
})
