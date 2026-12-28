import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { runbookFile } from "../../src/core/operators/fixtures/nights.ts"
import { Address } from "../../src/core/schema/address.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { resultsOf } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, roleIn, tells, wasTold, worldOf } from "./team.ts"

// A runbook in the real dsh, with its schedule, the prompt, the duty and the program of the product. The service is a file
// that only this test has, and the model is a script that does what the runbook says.

const nights = Address.make("operator/nights")

/** One look for each hour, then the copy if the state is the one of the runbook, and the report. */
const follows = (state: string) => (request: ModelRequest): Step => {
  const { conversation } = request
  const hours = conversation.filter(({ kind, text }) => kind === "user" && text.includes("It is the hour of the runbook `copies`")).length
  const reports = didWell(request, "runbook_report")
  if (hours <= reports) return say("Nothing is due.")
  const looks = conversation.filter(({ id, kind, text }) => kind === "call" && text.includes("cat ") && conversation.some((one) => one.kind === "result" && one.id === id))
  if (looks.length <= reports) return call("bash", { command: `cat '${state}'` })
  const saw = conversation.find(({ id, kind }) => kind === "result" && id === looks.at(-1)!.id)!.text
  if (!saw.includes("ready")) {
    return call("runbook_report", { name: "copies", text: "The copy is not done", stopped: "The state is locked, and the runbook expects ready" })
  }
  const copied = conversation.filter(({ kind, text }) => kind === "call" && text.includes("echo copied")).length
  if (copied <= reports) return call("bash", { command: "echo copied >> copies.txt; wc -l < copies.txt" })
  return call("runbook_report", { name: "copies", text: "The state is ready. Copied: one line more" })
}

it.live("a runbook runs at its hour, and stops when it finds a state that it does not expect", () =>
  Effect.gen(function*() {
    const files = yield* Files
    const world = yield* worldOf()
    const state = join(world.root, "service", "state")
    yield* files.write(state, "ready\n")
    yield* world.commitRecords(
      runbookFile("copies", { schedule: { cron: "* * * * *", time_zone: "UTC" } }, `1. Look at \`${state}\`. It has to say \`ready\`.\n2. Copy it.\n`),
      "Write a runbook"
    )
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) => {
          const asked = request.conversation.flatMap(({ kind, text }) => kind === "user" ? [...text.matchAll(/question from operator\/nights, about copies, id ([0-9a-f-]{36})/g)].map(([, id]) => id!) : [])
          return asked.length > didWell(request, "send") ? call("send", { address: nights, reply_to: asked[didWell(request, "send")], text: "Leave it so. I look at it." }) : undefined
        }),
        roleIn("operator", "operator", { name: "copies", cto: "general-cto" }, follows(state))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      const done = yield* dsh.unlessItEnds(store.waitFor(store.row("runbook_run", { runbook: "copies" as never, state: "done" })))
      expect(done.due_at).toMatch(/:00\.000Z$/)
      const session = yield* store.row("session", { address: nights })
      expect(done.session).toBe(session!.id)
      yield* files.write(state, "locked\n")
      const stopped = yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
        const run = yield* store.row("runbook_run", { state: "stopped" })
        const answer = yield* store.row("inbox", { address: nights, kind: "reply", state: "done" })
        return answer === undefined ? undefined : run
      })))
      expect(stopped.due_at > done.due_at).toBe(true)
      const report = yield* store.readText({ path: stopped.report_path!, sha256: stopped.report_sha256! })
      expect(report).toContain("The state is locked, and the runbook expects ready")
      // It touched nothing after what it saw
      const runs = yield* store.rows("runbook_run", { state: "done" })
      expect(yield* files.read(join(session!.workspace, "copies.txt"))).toBe("copied\n".repeat(runs.length))
      expect(yield* store.rows("outbox", { from_address: nights, kind: "reply" })).toHaveLength(runs.length)
      // dsh says each hour once, and mstack does not say it again
      expect((yield* store.rows("inbox", { address: nights, kind: "duty" })).every(({ attempts }) => attempts === 0)).toBe(true)
      expect(resultsOf(model, "operator").filter((text) => /^(refused|error)/i.test(text))).toEqual([])
      expect(yield* store.rows("flag")).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 300_000)

it.live("a run with no report is over when the next one begins, and the next one is followed once", () =>
  Effect.gen(function*() {
    const files = yield* Files
    const world = yield* worldOf()
    yield* world.commitRecords(runbookFile("copies", { schedule: { cron: "* * * * *", time_zone: "UTC" } }, "1. Copy it.\n"), "Write a runbook")
    const isHour = (text: string) => text.includes("It is the hour of the runbook `copies`")
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        roleIn("operator", "operator", { name: "copies", cto: "general-cto" }, (request) => {
          const { conversation } = request
          if (conversation.filter(({ kind, text }) => kind === "user" && isHour(text)).length < 2) return say("I leave it.")
          // What it is told after a report, if it is told anything, it does again
          const last = conversation.at(-1)!
          if (last.kind === "user") return call("bash", { command: "echo copied >> copies.txt" })
          return last.text.includes("has the report") ? say("It is done.") : call("runbook_report", { name: "copies", text: "Copied: one line more" })
        })
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      const runs = store.rows("runbook_run", {}, { order: ["due_at"] })
      // Until the run after it: what is owed of the second one would be said before
      const [first, ...others] = yield* dsh.unlessItEnds(store.waitFor(Effect.map(runs, (all) => all.filter(({ state }) => state === "done").length === 2 ? all : undefined)))
      expect(first).toMatchObject({ state: "stopped", report_path: null })
      expect(others.map(({ state }) => state)).toEqual(["done", "done"])
      const session = yield* store.row("session", { address: nights })
      expect(yield* files.read(join(session!.workspace, "copies.txt"))).toBe("copied\n".repeat(2))
      expect(yield* store.rows("outbox", { from_address: nights })).toHaveLength(2)
      const said = model.requestsOf("operator").at(-1)!.conversation.filter(({ kind }) => kind === "user").map(({ text }) => text)
      expect(said.some((text) => /`copies` is due by its hour\. Its run of \d\d:\d\d gave no report: look at what it did before you begin\./.test(text))).toBe(true)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 420_000)

it.live("a runbook with no hours runs when its CTO asks for it, that gets the report", () =>
  Effect.gen(function*() {
    const world = yield* worldOf()
    yield* world.commitRecords(runbookFile("undo", { schedule: null }, "1. Take it back.\n"), "Write a runbook")
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) =>
          wasTold(request, "The release failed") && didWell(request, "runbook_run") === 0
            ? call("runbook_run", { name: "undo", why: "The release of today failed" })
            : undefined),
        roleIn("operator", "operator", { name: "undo", cto: "general-cto" }, (request) =>
          didWell(request, "runbook_report") > 0
            ? say("It is done.")
            : call("runbook_report", { name: "undo", text: wasTold(request, "The release of today failed") ? "why was said" : "nobody said why" }))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* tells("The release failed")
      const run = yield* dsh.unlessItEnds(store.waitFor(store.row("runbook_run", { runbook: "undo" as never, state: "done" })))
      expect(yield* store.readText({ path: run.report_path!, sha256: run.report_sha256! })).toContain("why was said")
      expect(yield* store.rows("runbook_run")).toHaveLength(1)
      expect(yield* store.row("outbox", { from_address: nights, kind: "reply" })).toMatchObject({ address: "general-cto" })
      expect(yield* store.rows("flag", { state: "open" })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 300_000)
