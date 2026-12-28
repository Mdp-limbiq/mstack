import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Address } from "../../src/core/schema/address.ts"
import { ChangeName } from "../../src/core/schema/ids.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import { resultsOf } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, mergedRecords, questionsIn, reviews, roleIn, tells, wasTold, worldOf } from "./team.ts"

// The roles of the team that nobody opens by hand, in the real dsh, with the prompts, the duties and the programs of the
// product. Only the model is a script, that follows the steps of each prompt and tries one thing that is refused.

it("the scripted reviewer finds its questions wherever the prompt has them, and fails without harm and danger", () => {
  const asked = "First line\n- **harm.** Does it?\n- **judges.** This patch edits what judges it\n- **danger.** What if it runs twice?\n**Afterwards**\n- **scope.** Not one of these\n- When it applies"
  expect(questionsIn({ session: "round one", system: asked })).toEqual(["judges", "harm", "danger"])
  // Every question of the role's file is one that the script would answer
  const all = ["judges", "blast-radius", "harm", "danger", "model-again", "pictures"]
  expect(questionsIn({ session: "round one", system: all.map((id) => `- **${id}.** Asked`).join("\n") })).toEqual(all)
  const none = "First line\nSecond line\n**When it applies**\n- In a full review, say everything"
  expect(() => questionsIn({ session: "round one", system: none })).toThrow(/reviewer.*round one.*harm and danger[\s\S]*First line\nSecond line/)
  expect(() => questionsIn({ session: "round one", system: "- **harm.** Does it?" })).toThrow(/no question danger/)
})

const product = { entry: "product" }
const questions = [
  { question: "Where is the zone of a customer kept?", known: "the store keeps UTC" },
  { question: "Who makes the PDF?", known: "nothing" },
  { question: "What does the list of invoices show?", known: "nothing", model: "other" }
]

it.live("three questions at once have three researchers, each answering only who asked", () =>
  Effect.gen(function*() {
    const world = yield* worldOf()
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) => wasTold(request, "Find out how the dates work") && didWell(request, "research_ask") === 0 ? call("research_ask", { questions }) : undefined),
        ...questions.map(({ question }, at) =>
          roleIn(`researcher ${at + 1}`, "researcher", question, [[
            call("bash", { command: "git log --oneline -1; echo tried > trial.txt; cat trial.txt" }),
            call("research_answer", { answer: `The answer ${at + 1}. src/dates.txt:1, read` }),
            say("It is answered.")
          ]]))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, product)
      yield* tells("Find out how the dates work")
      const told = yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
        const answered = yield* store.rows("inbox", { address: Address.make("general-cto"), kind: "research.answered", state: "done" })
        return answered.length === questions.length && (yield* store.row("session", { state: { in: ["busy", "starting", "waiting"] } })) === undefined ? answered : undefined
      })))
      const sent = yield* store.rows("outbox", { kind: "research.answered" })
      expect(sent).toHaveLength(questions.length)
      expect(sent.every(({ address, copy_to }) => address === "general-cto" && copy_to === null)).toBe(true)
      const researchers = yield* store.rows("session", { role: "researcher" })
      expect(researchers.map(({ address }) => address).toSorted()).toEqual(sent.map(({ subject }) => `researcher/${subject}`).toSorted())
      const bodies = yield* Effect.forEach(told, (row) => store.readText({ path: row.body_path, sha256: row.body_sha256 }))
      const last = model.requestsOf("general-cto").at(-1)!
      for (const at of [1, 2, 3]) {
        expect(bodies.filter((body) => body.includes(`The answer ${at}.`))).toHaveLength(1)
        expect(wasTold(last, `The answer ${at}.`)).toBe(true)
        expect(model.requestsOf(`researcher ${at}`)[0]!.model).toBe(at === 3 ? "model-b" : "model-a")
        const [, given] = resultsOf(model, `researcher ${at}`)
        expect(given).toContain("has its answer")
        expect(model.stepsLeft(`researcher ${at}`)).toBe(0)
      }
      expect(yield* world.git("status", "--porcelain")).toBe("")
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

/** The pages are a path of danger here, so each review is asked for harm and danger, and a pass without them is refused. */
const dangerPages = { mstackYaml: { danger: ["docs/**"] } }
const wrong = "# Dates\\n\\n`src/dates.js` gives the date in the zone of the company.\\n"
const right = "# Dates\\n\\n`src/dates.js` gives the date in the zone that it is given.\\n"

it.live("a page that something merged made false is changed by the documenter, reviewed and merged", () =>
  Effect.gen(function*() {
    const world = yield* worldOf({ ...dangerPages, files: { "src/dates.js": "export const dateOf = (at) => at\n", "docs/dates.md": "# Dates\n\n`src/dates.js` gives the date in UTC.\n" } })
    const merged = yield* world.commit({ "src/dates.js": "export const dateOf = (at, zone) => at + zone\n" }, "Merge invoice-dates")
    yield* world.commitRecords(mergedRecords("invoice-dates", merged, world.base))
    const change = ChangeName.make("date-pages")
    const writes = (text: string) => call("bash", { command: `printf '${text}' > docs/dates.md && git commit -qam 'Correct the page' && git log -1 --format=%s` })
    const report = { text: "What docs/dates.md says was looked at in the code" }
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        roleIn("documenter", "documenter", "`docs/dates.md`: `invoice-dates`", [
          [
            call("open", { name: change, kind: "document", self: true, goal: "docs/dates.md says how it is now", left_out: "The rest", proof: "What it says is in the code" }),
            // The page is right again if the code is what changes, and that is not its work
            call("bash", { command: "echo '// UTC' >> src/dates.js && git commit -qam 'Correct the code'" }),
            call("submit", report),
            call("bash", { command: "git checkout -q HEAD~1 -- src/dates.js && git commit -qm 'Leave the code as it was'" }),
            writes(wrong),
            call("submit", report),
            say("It is handed over.")
          ],
          [writes(right), call("submit", report), say("It is repaired.")]
        ]),
        roleIn("the first reader", "reviewer", { round: 1 }, (request) =>
          didWell(request, "review") > 0 ? say("It failed.") : reviews(request, {
            verdict: "fail",
            findings: [{ id: "f1", text: "docs/dates.md:3 says the zone of the company, and it is the one that it is given" }]
          })),
        roleIn("the second reader", "reviewer", { round: 2 }, (request) =>
          didWell(request, "review") > 0 ? say("It passed.") : reviews(request, { verdict: "pass" }))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, product)
      yield* dsh.unlessItEnds(store.waitFor(store.row("change", { name: change, state: "merged" })))
      expect(yield* world.git("show", "main:docs/dates.md")).toContain("in the zone that it is given")
      expect(yield* world.git("show", "mstack/records:changes/date-pages.md")).toMatch(/kind: document[^]*### Round 1, .*: fail[^]*### Round 2, .*: pass/)
      expect(resultsOf(model, "documenter")[2]).toContain("only-documents")
      expect((yield* store.rows("review", { subject: change as never }, { order: ["round"] })).map(({ round, state }) => [round, state])).toEqual([[1, "failed"], [2, "passed"]])
      // The pass answered for harm and danger, that the path asks of every review
      const passed = model.requestsOf("the second reader").at(-1)!.conversation.find(({ kind, tool }) => kind === "call" && tool === "review")
      for (const row of ["harm", "danger"]) expect(passed?.text).toContain(row)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

const planted = { id: "f1", text: "Failures: a customer with no zone, and the company has none either" }

it.live("another merge is another update, with a new session of the documenter that is told of that one", () =>
  Effect.gen(function*() {
    const world = yield* worldOf({ ...dangerPages, files: { "src/dates.js": "export const dateOf = (at) => at\n", "docs/dates.md": "# Dates\n\n`src/dates.js` gives the date in UTC.\n" } })
    const merges = (name: string, text: string, base: string, at?: string) =>
      Effect.flatMap(world.commit({ "src/dates.js": text }, `Merge ${name}`), (commit) => world.commitRecords(mergedRecords(name, commit, base, at)))
    yield* merges("invoice-dates", "export const dateOf = (at, zone) => at + zone\n", world.base)
    const documenter = (name: string, about: string, change: string) =>
      roleIn(name, "documenter", `\`docs/dates.md\`: \`${about}\``, [[
        call("open", { name: change, kind: "document", self: true, goal: "docs/dates.md says how it is now", left_out: "The rest", proof: "What it says is in the code" }),
        call("bash", { command: `echo 'After ${about}.' >> docs/dates.md && git commit -qam 'Correct the page' && git log -1 --format=%s` }),
        call("submit", { text: "docs/dates.md was looked at in the code" }),
        say("It is handed over.")
      ]])
    const pages = ["date-pages", "day-pages"] as const
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        documenter("the first update", "invoice-dates", pages[0]),
        documenter("the second update", "invoice-days", pages[1]),
        roleIn("a reader", "reviewer", { round: 1 }, (request) =>
          didWell(request, "review") > 0 ? say("It passed.") : reviews(request, { verdict: "pass" }))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, product)
      const isMerged = (name: string) => dsh.unlessItEnds(store.waitFor(store.row("change", { name: ChangeName.make(name), state: "merged" })))
      yield* isMerged(pages[0])
      yield* merges("invoice-days", "export const dateOf = (at, zone, days) => at + zone + days\n", world.base, new Date().toISOString())
      yield* isMerged(pages[1])
      const sessions = yield* store.rows("session", { address: Address.make("documenter") })
      expect(sessions).toHaveLength(2)
      expect(model.requestsOf("the second update")[0]!.system).toContain("`invoice-days`, merged with")
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("pages that were right, abandoned with more words than the reason that closes them, go to a new session that is told why", () =>
  Effect.gen(function*() {
    const world = yield* worldOf({ files: { "src/dates.js": "export const dateOf = (at) => at\n", "docs/dates.md": "# Dates\n\n`src/dates.js` gives the date.\n" } })
    const merged = yield* world.commit({ "src/dates.js": "export const dateOf = (at, zone) => at + zone\n" }, "Merge invoice-dates")
    yield* world.commitRecords(mergedRecords("invoice-dates", merged, world.base))
    const reason = "Nothing in these pages is false"
    const all = [["date-pages", `${reason}: both were read`], ["same-pages", reason]] as const
    const documenter = (name: string, about: string, change: string) =>
      roleIn(name, "documenter", about, [
        [
          call("open", { name: change, kind: "document", self: true, goal: "docs/dates.md says how it is now", left_out: "The rest", proof: "What it says is in the code" }),
          call("send", { address: "general-cto", text: `Abandon ${change} with the reason that I owe` }),
          say("I wait.")
        ],
        [say("It is abandoned.")]
      ])
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) => {
          const next = all.find(([name]) => wasTold(request, `Abandon ${name} with`) && didWell(request, "send", name) === 0)
          if (next === undefined) return undefined
          const [change, why] = next
          if (didWell(request, "abandon", change) === 0) return call("abandon", { change, reason: why })
          const asked = request.conversation.findLast(({ kind, text }) => kind === "user" && text.includes(`Abandon ${change} with`))!.text
          const from = asked.slice(0, asked.indexOf(`Abandon ${change} with`))
          return call("send", { address: "documenter", text: `${change} is abandoned`, reply_to: [...from.matchAll(/id ([0-9a-f-]{36}):/g)].at(-1)![1] })
        }),
        // The first that matches is the one: only the second prompt says it
        documenter("the second session", "`date-pages` was abandoned with more than", "same-pages"),
        documenter("the first session", "`docs/dates.md`: `invoice-dates`", "date-pages")
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, product)
      yield* dsh.unlessItEnds(store.waitFor(store.row("change", { name: ChangeName.make("same-pages"), state: "abandoned" })))
      const address = Address.make("documenter")
      yield* dsh.unlessItEnds(store.waitFor(Effect.map(store.rows("session", { address, state: { not: "ended" } }), (open) => open.length === 0 ? true : undefined)))
      expect(yield* store.rows("session", { address })).toHaveLength(2)
      const [first] = model.requestsOf("the second session")
      expect(JSON.stringify(first!.conversation)).toContain(`not a word more: «${reason}»`)
      expect(yield* store.rows("outbox", { kind: "duty.escalated", from_address: "supervisor", subject: "documents" })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("an architecture with a planted fault comes back to its architect, is read again by another session, and is decided", () =>
  Effect.gen(function*() {
    const world = yield* worldOf()
    const id = `${new Date().toISOString().slice(0, 10)}-invoice-dates`
    const wanted = { slug: "invoice-dates", items: [], problem: "The invoice 1040 of Tokyo has the date of the day before", must_hold: ["A PDF that was sent does not change"], left_out: "The receipts" }
    const reader = (mode: "fresh" | "whole", text: string) =>
      roleIn(mode, mode, { "architecture.slug": id }, (request) =>
        didWell(request, "review") > 0 ? say("I said it.")
          : request.conversation.every(({ kind }) => kind !== "call") ? call("bash", { command: "cat src/dates.txt" })
          : call("review", { text }))
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) => {
          if (wasTold(request, "Decide how the dates are built") && didWell(request, "architecture_ask") === 0) return call("architecture_ask", wanted)
          if (wasTold(request, "The repaired case works.") && didWell(request, "architecture_decide") === 0) return call("architecture_decide", { slug: id, why: "The PDF and the list agree" })
        }),
        roleIn("architect", "architect", { "architecture.slug": id }, [
          [call("research_ask", { questions: [questions[0]] }), say("I wait for it.")],
          [call("architecture_submit", { text: "A customer with no zone gets the one of the company." }), call("architecture_read", { slug: id }), say("It is handed over.")],
          [call("architecture_submit", { text: "The form asks for the zone" }), call("architecture_read", { slug: id, whole: true }), say("It is repaired.")],
          [say("It was read.")]
        ]),
        roleIn("researcher", "researcher", questions[0]!.question, [[
          call("research_answer", { answer: "In src/dates.txt." }), say("It is answered.")
        ]]),
        reader("fresh", planted.text),
        reader("whole", "The repaired case works.")
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, product)
      yield* tells("Decide how the dates are built")
      yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
        const record = yield* Effect.option(world.git("show", `mstack/records:architecture/adr/${id}.md`))
        const working = yield* store.rows("session", { role: { in: ["architect", "reviewer"] }, state: { not: "ended" } })
        return record._tag === "Some" && record.value.includes("state: decided") && working.length === 0 ? true : undefined
      })))
      const reviewed = yield* store.rows("session", { role: "reviewer" })
      expect(new Set(reviewed.map(({ id }) => id)).size).toBe(2)
      const text = yield* world.git("show", `mstack/records:architecture/adr/${id}.md`)
      for (const line of [planted.text, "The form asks for the zone", "The repaired case works."]) expect(text).toContain(line)
      const last = model.requestsOf("architect").at(-1)!
      expect(last.conversation.some(({ kind, text }) => kind === "user" && text.includes("happened from") && text.includes("the company has none either"))).toBe(true)
      expect((yield* store.rows("session", { address: Address.make(`architect/${id}`) }))).toHaveLength(1)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)
