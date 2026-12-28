import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { RecordFiles } from "../../../test/support/records.ts"
import { startingRecords } from "../../../test/support/world.ts"
import product from "../../programs/product.ts"
import { one, owes } from "../architectures/fixtures/programs.ts"
import { finishIntent } from "../owner/index.ts"
import { sheetHash } from "../owner/marks.ts"
import { printBody } from "../schema/body.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { layerTeam, news, refusal } from "../stages/fixtures/team.ts"
import { dieIn, openIntents } from "./fixtures/died.ts"
import { askFile, sheetFile } from "./fixtures/files.ts"
import { productOf } from "./now.ts"

const id = "2026-12-23-cenas"
const files = {
  ...startingRecords({ lines: ["web"], started_on: "2.0" }),
  ...askFile(id, "La ficha", { for: "sheet", requests: [id] })
}
const again = { ...files, ...sheetFile({ state: "draft" }) }
const given = { text: "Ana arma las cenas.  \n\n## El mapa\n\nUna página.\n" }

const answers = (over: object = {}, its = id) => one(productOf(its), product, "answer", { ...given, ...over }, { filled: { id: its } })
const read = <K extends "product" | "product-ask">(kind: K, its?: string) => Effect.flatMap(Records, (records) => records.get(kind, its))
const sheetNow = Effect.map(read("product"), ({ value }) => value)
const commits = Effect.map(RecordFiles, ({ commits }) => commits)

const test = (name: string, records: Readonly<Record<string, string>>, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTeam({ records: { files: records } }) as any)) as Effect.Effect<unknown>, 30_000)

describe("the sheet that the product role gives", () => {
  test("is free text, committed with its ask by its own session, and the controller is told", files, Effect.gen(function*() {
    expect(yield* owes("product")).toEqual([`product/${id}: ${id}`])
    expect(yield* answers()).toEqual({ id, state: "answered", to: "controller" })
    const sheet = yield* sheetNow
    expect(sheet.header).toEqual({ format: "2.0", rev: 1, state: "draft", ask: id, closed: null })
    expect(printBody(sheet)).toBe(given.text)
    expect(sheetHash(sheet)).not.toBe(sheetHash({ ...sheet, before: " " + sheet.before }))
    expect((yield* read("product-ask", id)).value.header).toMatchObject({ rev: 2, state: "answered", closed: null })
    expect(yield* commits).toMatchObject([{ by: `product/${id}`, paths: [`product/asks/${id}.md`, "product.md"] }])
    expect(yield* news(id)).toMatchObject([{ kind: "product.answered", from: `product/${id}`, to: "controller", wakes: "yes", body: { ask: id } }])
    expect(yield* owes("product")).toEqual([])
    expect(yield* openIntents).toEqual([])
  }))

  test("over one that the owner closed keeps when that was, and is a draft", again, Effect.gen(function*() {
    const before = (yield* sheetNow).header
    yield* answers()
    expect((yield* sheetNow).header).toMatchObject({ rev: before.rev + 1, state: "draft", ask: id, closed: before.closed })
  }))

  test("no-key: a secret in any part of the sheet reaches neither records, intents nor messages", files, Effect.gen(function*() {
    for (const part of ["Cambios", "Alcance", "Texto"]) {
      expect(yield* refusal(answers({ text: `## ${part}\nUsa ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
    }
    expect(yield* commits).toEqual([])
    expect(yield* (yield* Store).rows("intent")).toEqual([])
    expect(yield* news(id)).toEqual([])
    expect(yield* owes("product")).toEqual([`product/${id}: ${id}`])
  }))
})

describe("the same answer again", () => {
  test("prints the same and writes nothing. Another one is refused", again, Effect.gen(function*() {
    const first = yield* answers()
    expect(yield* answers()).toEqual(first)
    expect(yield* commits).toHaveLength(1)
    expect(yield* news(id)).toHaveLength(1)
    for (const over of [{ text: "Otra cosa" }, { text: given.text.trim() + "\n\n" }]) {
      expect(yield* refusal(answers(over))).toBe("already-answered")
    }
  }))

  test("at the same moment, is one", files, Effect.gen(function*() {
    const [one, two] = yield* Effect.all([answers(), answers()], { concurrency: "unbounded" })
    expect(one).toEqual(two)
    expect(yield* commits).toHaveLength(1)
    expect(yield* news(id)).toHaveLength(1)
  }))

  for (const records of [false, true]) {
    test(`is finished once when it died ${records ? "after" : "before"} the records`, files, Effect.gen(function*() {
      const left = yield* dieIn(records, answers())
      expect(yield* news(id)).toEqual([])
      expect([yield* finishIntent(left), yield* finishIntent(left)]).toEqual([true, true])
      expect(yield* news(id)).toMatchObject([{ kind: "product.answered", to: "controller" }])
      expect((yield* sheetNow).header).toMatchObject({ rev: 1 })
      expect(printBody(yield* sheetNow)).toBe(given.text)
      expect(yield* answers()).toEqual({ id, state: "answered", to: "controller" })
      expect(yield* commits).toHaveLength(1)
      expect(yield* openIntents).toEqual([])
    }))
  }
})
