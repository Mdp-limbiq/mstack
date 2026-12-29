import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { defaultMstackYaml } from "../../test/support/world.ts"
import { printYaml } from "../core/schema/codec.ts"
import { ChangeName } from "../core/schema/ids.ts"
import { Jobs } from "../core/services/host.ts"
import { Files } from "../core/services/platform.ts"
import { Tree } from "../core/services/tree.ts"
import { Store } from "../core/services/store.ts"
import { callProgram, generalCto, owner, refusalOf, role, supervisor } from "../core/tree/fixtures/call.ts"
import { layerJobs, layerSandbox } from "../core/tree/fixtures/host.ts"
import { layerShop, recordsOf, Shop, submitted } from "../core/tree/fixtures/shop.ts"
import type { ShopOptions } from "../core/tree/fixtures/shop.ts"
import { makeSignal } from "../core/tree/fixtures/signal.ts"
import check from "./check.ts"
import merge from "./merge.ts"

const shopTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(layerShop(options)))) as Effect.Effect<void, unknown>)
/** With the jobs of dsh and its sandbox, as a role has them. */
const inDsh = (options: ShopOptions) => Layer.mergeAll(layerShop(options), layerJobs, layerSandbox)
const dshTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.provide(inDsh(options)))) as Effect.Effect<void, unknown>)

const root = `"$(dirname "$(git remote get-url origin)")"`
const gated: ShopOptions = {
  mstackYaml: { checks: { quick: `cat ${root}/go > /dev/null; sh check.sh quick`, full: `cat ${root}/go > /dev/null; sh check.sh full`, timeout_minutes: 30 } }
}
const writer = role("writer", "writer/dates", { change: "dates" })

/** The messages, when there are as many. */
const messages = (count: number) =>
  Effect.gen(function*() {
    const store = yield* Store
    const rows = yield* store.waitFor(Effect.map(store.rows("outbox", {}, { order: ["kind"] }), (all) => all.length >= count ? all : undefined))
    return yield* Effect.forEach(rows, ({ address, body_path, body_sha256, kind }) =>
      Effect.map(store.readText({ path: body_path, sha256: body_sha256 }), (text) => ({ address, kind, text })))
  })
/** The store looks again every so often, and here the clock is of the test. Each second of it lets the disk answer. */
const whileTimePasses = <A, E, R>(waits: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(waits, Effect.forever(Effect.andThen(TestClock.adjust("1 second"), Effect.promise(() => new Promise((next) => setImmediate(next))))))
const jobEnds = Effect.flatMap(Jobs, (jobs) => jobs.wait("1"))

describe("from a shell", () => {
  shopTest("--own tries the commit's preparation and checks without giving a pass to the merge", {
    noQuick: true, recordFiles: recordsOf("dates"), mstackYaml: { checks: { full: "test -f ready", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    const yaml = printYaml({
      ...defaultMstackYaml, prepare: "touch ready", prepare_inputs: ["mstack.yaml"],
      checks: { quick: "echo candidate", full: "test -f ready", timeout_minutes: 5 }
    })
    const { commit } = yield* submitted("dates", { "mstack.yaml": yaml }, { approved: "2026-12-21T10:00:00.000Z" })
    const quick = yield* callProgram(check, owner, { commit, own: true }, { text: true })
    expect(quick.code).toBe(0)
    expect(yield* (yield* Files).read(/The whole log: (.*)\n/.exec(quick.text)![1]!)).toContain("candidate")
    const { answers } = yield* callProgram(check, owner, { commit, own: true, suite: "full" })
    expect(answers).toMatchObject([{ state: "passed", suite: "full", log: expect.stringMatching(/\.log$/) }])
    expect(answers[0]!["tree_key"]).not.toBe(yield* (yield* Tree).key(commit, "full"))
    expect(yield* (yield* Store).row("submission", { commit })).toMatchObject({ quick_key: null, full_key: null, conflict: null })
    expect((yield* callProgram(merge, supervisor, { run: true })).answers).toMatchObject([{ change: "dates", result: "failed" }])
    expect(yield* (yield* Tree).base).toBe((yield* Shop).base)
  }))

  shopTest("checks the base when nobody names a commit, with the quick ones when there are", {}, Effect.gen(function*() {
    const { base } = yield* Shop
    const { answers, code } = yield* callProgram(check, owner, {})
    expect({ answers, code }).toMatchObject({ code: 0, answers: [{ commit: base, suite: "quick", state: "passed" }] })
    expect(answers[0]!["lines"].join("\n")).toContain("no sandbox")
    const again = yield* callProgram(check, owner, { commit: base })
    expect(again.answers[0]).toMatchObject({ state: "passed", tree_key: answers[0]!["tree_key"] })
    expect(again.answers[0]!["passed_at"]).toMatch(/^\d{4}-/)
    expect((yield* callProgram(check, owner, {}, { text: true })).text).toMatch(/^The quick checks passed on this same tree at .* Nothing ran\n$/)
    expect((yield* callProgram(check, owner, { again: true })).answers[0]!["passed_at"]).toBeUndefined()
  }))

  shopTest("checks with the full ones in a project with no quick ones", { noQuick: true }, Effect.gen(function*() {
    expect((yield* callProgram(check, owner, {})).answers).toMatchObject([{ suite: "full", state: "passed" }])
    expect(yield* Effect.flip(callProgram(check, owner, { suite: "quick" }))).toMatchObject({ _tag: "Misused" })
  }))

  shopTest("ends with 1 when they fail, with the end of the log and where it is", {}, Effect.gen(function*() {
    const bad = yield* (yield* Shop).change("bad", { broken: "the sum" })
    const { code, text } = yield* callProgram(check, owner, { commit: bad }, { text: true })
    expect(code).toBe(1)
    expect(text).toContain("The quick checks failed twice")
    expect(text).toContain("the quick checks fail: the sum")
    const log = /The whole log: (.*)\n/.exec(text)![1]!
    expect(yield* (yield* Files).read(log)).toContain("the sum")
  }))

  shopTest("refuses a commit that is not there", {}, Effect.gen(function*() {
    expect(yield* refusalOf(check, owner, { commit: "1".repeat(40) })).toBe("no-such-commit")
    const tree = yield* (yield* Shop).git("rev-parse", "main^{tree}")
    expect(yield* refusalOf(check, owner, { commit: tree })).toBe("no-such-commit")
  }))

  shopTest("refuses one that does not merge with the base, only for the full ones", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const late = yield* shop.change("late", { "src/dates.txt": "mine\n" })
    yield* shop.commit({ "src/dates.txt": "theirs\n" })
    expect(yield* refusalOf(check, owner, { commit: late, suite: "full" })).toBe("conflict-with-base")
    expect((yield* callProgram(check, owner, { commit: late })).code).toBe(0)
  }))

  shopTest("refuses a result when the command changed what git tracks", {
    mstackYaml: { checks: { quick: "echo x > README.md", full: "true", timeout_minutes: 5 } }
  }, Effect.gen(function*() {
    expect(yield* refusalOf(check, owner, {})).toBe("changed-files")
  }))

  shopTest("waits, because nobody goes on when it ends", {}, Effect.gen(function*() {
    expect(yield* Effect.flip(callProgram(check, owner, { detach: true }))).toMatchObject({ _tag: "Misused" })
  }))

  shopTest("is not for a chat that is not the controller", {}, Effect.gen(function*() {
    expect(yield* refusalOf(check, { _tag: "Chat", chats: [] }, {})).toBe("not-yours")
  }))
})

describe("from the session of a role", () => {
  dshTest("a writer checks what it has just committed, and has the answer in its turn", {}, Effect.gen(function*() {
    const shop = yield* Shop
    const mine = yield* shop.workspace("dates")
    yield* submitted("dates", {}, { submit: false })
    const first = yield* mine.commit({ broken: "one" })
    expect(yield* callProgram(check, writer, {})).toMatchObject({ code: 1, answers: [{ commit: first, suite: "quick", state: "failed" }] })
    // Its id, before anybody took it
    const second = yield* mine.commit({ broken: "two" })
    const again = yield* callProgram(check, writer, { commit: second })
    expect(again.answers).toMatchObject([{ commit: second, state: "failed" }])
    expect(again.answers[0]!["lines"].join("\n")).toContain("2 different trees of yours failed one after the other. Stop and think")
    expect(again.answers[0]!["lines"].join("\n")).not.toContain("no sandbox")
    yield* mine.commit({ broken: null })
    expect(yield* callProgram(check, writer, {})).toMatchObject({ code: 0, answers: [{ state: "passed" }] })
    expect(yield* (yield* Store).rows("outbox")).toEqual([])
  }))

  dshTest("a reviewer checks the submission that it reads", {}, Effect.gen(function*() {
    const { commit } = yield* submitted("dates", { "a.txt": "a" })
    expect((yield* callProgram(check, role("reviewer", "reviewer/dates", { change: "dates" }), {})).answers).toMatchObject([{ commit, state: "passed" }])
  }))

  dshTest("the full checks do not hold its turn, and the result comes as a message", gated, Effect.gen(function*() {
    const go = yield* makeSignal("go")
    const { commit } = yield* submitted("dates", { "a.txt": "a" })
    const reviewer = role("reviewer", "reviewer/dates", { change: "dates" })
    const { answers, code } = yield* callProgram(check, reviewer, { suite: "full" })
    expect({ answers, code }).toMatchObject({ code: 0, answers: [{ commit, suite: "full", state: "running" }] })
    yield* go.said
    expect(yield* messages(1)).toMatchObject([{ kind: "checks.passed", address: "reviewer/dates" }])
    // Now it is known, so it is answered at once
    expect((yield* callProgram(check, reviewer, { suite: "full" })).answers).toMatchObject([{ state: "passed" }])
  }))

  dshTest("a failure comes with its end, and with its log", {}, Effect.gen(function*() {
    const { commit } = yield* submitted("dates", { broken: "the dates" })
    yield* callProgram(check, role("reviewer", "reviewer/dates", { change: "dates" }), { suite: "full" })
    // Its writer is told by the stage of the change, and who asked by the run
    const all = yield* messages(2)
    expect(all.map(({ address, kind }) => [kind, address]).sort()).toEqual([["checks.failed", "reviewer/dates"], ["checks.failed", "writer/dates"]])
    const message = all.find(({ address }) => address === "reviewer/dates")
    expect(message!.text).toContain("the full checks fail: the dates")
    expect(message!.text).toContain(".log")
    expect(message!.text).toContain(commit)
  }))

  dshTest("what its stage already told it is not said again", {}, Effect.gen(function*() {
    const { commit } = yield* submitted("dates", { broken: "x" })
    yield* callProgram(check, writer, { commit, suite: "full" })
    yield* jobEnds
    expect(yield* messages(1)).toMatchObject([{ kind: "checks.failed", address: "writer/dates", text: expect.stringContaining("the full checks fail: x") }])
  }))

  dshTest("a conflict is answered at once, also when it asked not to wait", {}, Effect.gen(function*() {
    const shop = yield* Shop
    yield* submitted("dates", { "src/dates.txt": "mine\n" })
    const base = yield* shop.commit({ "src/dates.txt": "theirs\n" })
    const reviewer = role("reviewer", "reviewer/dates", { change: "dates" })
    expect(yield* refusalOf(check, reviewer, { suite: "full", detach: true })).toBe("conflict-with-base")
    expect(yield* (yield* Store).row("submission", { change: ChangeName.make("dates") })).toMatchObject({ conflict: { base } })
  }))

  it.effect("after ten minutes it says so with 4, and the result comes as a message", () =>
    Effect.gen(function*() {
      const go = yield* makeSignal("go")
      const waits = yield* makeSignal("waits")
      yield* submitted("dates", { "a.txt": "a" })
      const asked = yield* Effect.forkChild(callProgram(check, role("reviewer", "reviewer/dates", { change: "dates" }), {}))
      yield* waits.heard
      yield* TestClock.adjust("10 minutes")
      expect(yield* Fiber.join(asked)).toMatchObject({ code: 4, answers: [{ state: "running", seconds: 600 }] })
      yield* go.said
      expect(yield* whileTimePasses(messages(1))).toMatchObject([{ kind: "checks.passed", address: "reviewer/dates" }])
    }).pipe(Effect.provide(inDsh({
      mstackYaml: { checks: { quick: `echo here > ${root}/waits; cat ${root}/go > /dev/null`, full: "true", timeout_minutes: 30 } }
    }))) as Effect.Effect<void, unknown>)

  shopTest("with no dsh, the full checks of a role do not start", {}, Effect.gen(function*() {
    expect(yield* Effect.flip(callProgram(check, generalCto, { suite: "full" }))).toMatchObject({ _tag: "Unavailable" })
    expect((yield* callProgram(check, supervisor, { suite: "full" })).answers).toMatchObject([{ state: "passed" }])
  }))
})
