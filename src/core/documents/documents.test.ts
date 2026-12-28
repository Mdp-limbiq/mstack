import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import abandon from "../../programs/abandon.ts"
import merge from "../../programs/merge.ts"
import open from "../../programs/open.ts"
import review from "../../programs/review.ts"
import { owed, owedOf } from "../architectures/fixtures/programs.ts"
import { layerDuties } from "../duties/index.ts"
import { layerGuidance } from "../guidance/index.ts"
import { Address } from "../schema/address.ts"
import { Slug, Time, Uuid } from "../schema/ids.ts"
import { Guidance } from "../services/guidance.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Checks } from "../services/tree.ts"
import { answers, as, Computer, cto, finding, handOver, named, sessionOf, write } from "../stages/fixtures/team.ts"
import { callProgram, generalCto, supervisor } from "../tree/fixtures/call.ts"
import { openSandbox } from "../tree/fixtures/host.ts"
import { inBase, layerShop, recordsOf, Shop, submitted } from "../tree/fixtures/shop.ts"
import type { ShopOptions } from "../tree/fixtures/shop.ts"
import { Stages } from "../services/stages.ts"
import { documentsNow, nothingIsFalse } from "./now.ts"

const documenter = Address.make("documenter")
const layerAll = (options: ShopOptions) =>
  layerGuidance.pipe(
    Layer.provideMerge(layerDuties),
    Layer.provideMerge(openSandbox),
    Layer.provideMerge(Layer.effect(Computer, Shop)),
    Layer.provideMerge(layerShop(options))
  )
const test = (name: string, options: ShopOptions, body: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(body.pipe(Effect.provide(layerAll(options) as any))) as Effect.Effect<void, unknown>, 180_000)

const files = {
  "src/dates.js": "export const dateOf = (at) => at\n",
  "src/sums.js": "export const total = 0\n",
  "docs/dates.md": "# Dates\n\n`src/dates.js` gives the date in UTC.\n",
  "docs/names.md": "# Names\n\n`dateOf` gives a date.\n",
  "docs/other.md": "# Other\n\nNothing of this.\n",
  "docs/tree.md": "# The folders\n\nAll the code is in src/.\n",
  "CLAUDE.md": "Read src/dates.js\n"
}
const one: ShopOptions = { files, recordFiles: recordsOf("dates") }
const two: ShopOptions = { files, recordFiles: { ...recordsOf("dates"), ...recordsOf("sums", { item: "WEB-002" }) } }

const zone = { "src/dates.js": "export const dateOf = (at, zone) => at + zone\n" }
const queue = callProgram(merge, supervisor, { run: true })
const goesIn = (name: string, contents: Readonly<Record<string, string | null>>, given: object = {}) =>
  submitted(name, contents, { approved: "2026-12-21T10:00:00.000Z", ...given }).pipe(
    Effect.andThen(queue),
    Effect.tap((ran) => Effect.sync(() => expect(ran).toMatchObject({ code: 0, answers: [{ change: name, result: "merged" }] })))
  )
const now = Effect.flatMap(Shop, ({ project }) => documentsNow(project))
const pages = Effect.map(now, (its) => its.pages.map(({ changes, path }) => `${path}: ${changes.join(", ")}`))

/** What the supervisor does at the side of a `submit`: the quick checks that its session waits for. */
const hands = Effect.fnUntraced(function*(change: string, commit: string) {
  const store = yield* Store
  const checks = yield* Checks
  yield* sessionOf(documenter, { change: null })
  const waits = store.waitFor(store.row("session", { address: documenter, state: "waiting" }))
  // `ignore_paths` takes the pages out of the key: the second time the checks passed already, and `submit` may not wait
  const answered = yield* Deferred.make<void>()
  const [answer] = yield* Effect.all([
    Effect.tap(handOver(change, {}, documenter), () => Deferred.succeed(answered, undefined)),
    Effect.andThen(Effect.raceFirst(waits, Deferred.await(answered)), checks.run({ commit: commit as never, suite: "quick", asked_by: "supervisor" }))
  ], { concurrency: "unbounded" })
  return answer
})

const reads = Effect.fnUntraced(function*(change: string, given: Readonly<Record<string, unknown>>) {
  const store = yield* Store
  const { facts: { last }, round, scope } = yield* (yield* Stages).of(named(change))
  const reviewer = Address.make(`reviewer/${change}`)
  yield* store.transaction((tx) => tx.update("session", { address: reviewer }, { state: "ended" }))
  const { id: session } = yield* sessionOf(reviewer)
  const at = Time.make(new Date().toISOString())
  yield* store.transaction((tx) =>
    tx.insert("review", {
      id: Uuid.make(randomUUID()), subject_kind: "change", subject: Slug.make(change), submission: last!.number, architecture_rev: null, mode: null, point: null, round, scope, session, state: "running", text_path: null, text_sha256: null, at
    }))
  return yield* as(reviewer, review, { answers, commit: last!.commit, ...given })
})
const opens = (name: string, page: string) => as(documenter, open, { name, kind: "document", goal: `${page} says how it is now`, left_out: "The rest", proof: "Each thing that it says was looked at in the code" })

describe("a page that something merged made false", () => {
  test("is changed by the documenter, reviewed and merged", one, Effect.gen(function*() {
    expect(yield* owedOf("document")).toEqual([])
    yield* goesIn("dates", zone)

    const [duty] = yield* owedOf("document")
    expect(duty).toMatchObject({ address: "documenter", subject: "documents" })
    const { body } = yield* owed((duties) => duties.message(duty!))
    expect((body as { readonly text: string }).text).toContain("- dates: Que dates funcione")
    expect((body as { readonly text: string }).text).toContain("- docs/dates.md: dates\n- docs/names.md: dates")

    yield* sessionOf(documenter, { change: null })
    yield* opens("date-pages", "docs/dates.md")
    // It has its own change now, and owes no other
    expect(yield* owedOf("document")).toEqual([])

    const wrong = yield* write("date-pages", { "docs/dates.md": "# Dates\n\n`src/dates.js` gives the date in the zone of the company.\n" }, documenter)
    expect(yield* hands("date-pages", wrong)).toMatchObject({ change: "date-pages", checks: "passed" })
    yield* reads("date-pages", { verdict: "fail", findings: [{ ...finding, text: "docs/dates.md:3 says the zone of the company, and it is the one that it is given" }] })
    const right = yield* write("date-pages", {
      "docs/dates.md": "# Dates\n\n`src/dates.js` gives the date in the zone that it is given.\n",
      "docs/names.md": "# Names\n\n`dateOf` gives a date in a zone.\n"
    }, documenter)
    yield* hands("date-pages", right)
    expect(yield* reads("date-pages", { verdict: "pass" })).toMatchObject({ verdict: "pass", round: 2 })

    yield* (yield* Checks).run({ commit: right, suite: "full", asked_by: "supervisor" })
    expect(yield* queue).toMatchObject({ code: 0, answers: [{ change: "date-pages", result: "merged" }] })
    expect(yield* inBase("docs/dates.md")).toContain("in the zone that it is given")
    expect((yield* (yield* Records).get("change", "date-pages")).value.header).toMatchObject({ outcome: "merged", kind: "document", writer: "documenter" })
    expect(yield* (yield* Store).rows("outbox", { kind: "change.merged", subject: "date-pages" })).toMatchObject([{ address: cto }])
    expect(yield* owedOf("document")).toEqual([])
  }))

  test("is read once, although it was right: the change that found it so is abandoned", one, Effect.gen(function*() {
    yield* goesIn("dates", zone)
    expect(yield* pages).toHaveLength(2)
    yield* sessionOf(documenter, { change: null })
    yield* opens("date-pages", "docs/dates.md")
    yield* as(cto, abandon, { change: "date-pages", reason: `«${nothingIsFalse}».` })
    expect(yield* pages).toEqual([])
  }))

  test("is owed again when its change is abandoned for another reason", one, Effect.gen(function*() {
    yield* goesIn("dates", zone)
    const [duty] = yield* owedOf("document")
    expect(((yield* owed((duties) => duties.message(duty!))).body as { readonly text: string }).text).toContain(`with this reason and not a word more: «${nothingIsFalse}»`)
    yield* sessionOf(documenter, { change: null })
    yield* opens("date-pages", "docs/dates.md")
    yield* as(cto, abandon, { change: "date-pages", reason: "It says something false: open it again and look at the code first" })
    expect(yield* pages).toEqual(["docs/dates.md: dates", "docs/names.md: dates"])
    expect((yield* owedOf("document"))[0]).toMatchObject({ address: "documenter", revision: duty!.revision })
    expect((yield* (yield* Guidance).brief(documenter, new Set())).system).not.toContain("was abandoned")
    // Nor is it the sentence that leaves one of them out
    for (const [at, more] of [", except docs/names.md", "; only docs/names.md is", ": except docs/names.md", ". Except docs/names.md, that is false", ".\n\nOnly docs/names.md is"].entries()) {
      yield* opens(`date-names-${at}`, "docs/dates.md")
      yield* as(cto, abandon, { change: `date-names-${at}`, reason: `${nothingIsFalse}${more}` })
      expect([more, yield* pages]).toEqual([more, ["docs/dates.md: dates", "docs/names.md: dates"]])
      // It has the revision of the first time, whose message is not written again: a new session has its prompt and what it owes
      const [again] = yield* owedOf("document")
      expect(again).toMatchObject({ revision: duty!.revision, says: expect.stringContaining(`not a word more: «${nothingIsFalse}»`) })
      const why = `\`date-names-${at}\` was abandoned with more than «${nothingIsFalse}» in its reason`
      const { system, turn } = yield* (yield* Guidance).brief(documenter, new Set())
      expect(system).toContain(why)
      expect(turn).toContain(`not a word more: «${nothingIsFalse}»`)
      // And with another merge there is another message
      expect(((yield* owed((duties) => duties.message(again!))).body as { readonly text: string }).text).toContain(why)
    }
    // A page that a CTO writes itself is not the reading of all of them
    yield* sessionOf(cto, { change: null })
    yield* as(cto, open, { name: "one-page", kind: "document", self: true, goal: "docs/other.md says more", left_out: "The rest", proof: "It is read" })
    yield* as(cto, abandon, { change: "one-page", reason: nothingIsFalse })
    expect(yield* pages).toHaveLength(2)
  }))
})

describe("what the documenter owes", () => {
  test("is only the pages that speak of what changed", { ...two, recordFiles: { ...two.recordFiles, ...recordsOf("rest", { item: "WEB-003" }) } }, Effect.gen(function*() {
    yield* goesIn("dates", { ...zone, "docs/names.md": "# Names\n\n`dateOf` gives a date in a zone.\n" })
    // The change brought one of them, and the file for agents is not a page
    expect(yield* pages).toEqual(["docs/dates.md: dates"])
    yield* goesIn("sums", { "src/sums.js": "export const total = 1\n" }, { item: "WEB-002" })
    expect(yield* pages).toEqual(["docs/dates.md: dates"])
    // A file that enters a folder, and a page is asked for the folder
    yield* goesIn("rest", { "src/new.js": "export const other = 1\n" }, { item: "WEB-003" })
    expect(yield* pages).toEqual(["docs/dates.md: dates", "docs/tree.md: rest"])
    expect((yield* now).merges.map(({ change }) => change)).toEqual(["dates", "rest"])
  }))

  test("waits until the batch is out", two, Effect.gen(function*() {
    const store = yield* Store
    yield* goesIn("dates", zone)
    yield* submitted("sums", { "src/sums.js": "export const total = 1\n" }, { item: "WEB-002" })
    const [batch] = yield* store.rows("batch")
    yield* store.transaction((tx) => tx.insert("batch_member", { batch: batch!.id, change: named("sums"), submission: 1, position: 2, link_commit: batch!.tip_commit, result: "waiting" }))
    expect(yield* pages).toEqual([])
    yield* store.transaction((tx) => tx.update("batch_member", { change: named("sums") }, { result: "failed" }))
    expect(yield* pages).toHaveLength(2)
  }))

  test("nothing with no change that was merged, and nothing when no page speaks of it", { ...one, files: { ...files, "docs/dates.md": null, "docs/names.md": null } }, Effect.gen(function*() {
    expect(yield* pages).toEqual([])
    yield* goesIn("dates", zone)
    expect(yield* now).toEqual({ merges: [], pages: [] })
  }))
})
