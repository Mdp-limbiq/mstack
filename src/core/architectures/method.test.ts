import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { pass } from "../../../test/support/clock.ts"
import { defaultProject } from "../../../test/support/world.ts"
import record from "../../programs/record.ts"
import { Place } from "../program/place.ts"
import { killedAtEach } from "../records/fixtures/killed.ts"
import { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import { Git, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Computer, layerTeam, news, refusal } from "../stages/fixtures/team.ts"
import type { TeamOptions } from "../stages/fixtures/team.ts"
import { approveTarget, asked, cto, decided, decides, drops, find, header, inGit, infra, ownerSaid, passes, pointText, puts, stageText, target, targetText, web } from "./fixtures/method.ts"
import { one, owedOf, submits } from "./fixtures/programs.ts"
import { architectOf } from "./messages.ts"
import { inBlock } from "./proposed.ts"

// The target, the stages and the points, in a real repository: every record here is in the branch of git.

const test = (name: string, body: Effect.Effect<unknown, unknown, any>, more: TeamOptions = {}) =>
  it.effect(name, () =>
    (body as Effect.Effect<unknown>).pipe(
      Effect.provide(layerTeam({ ...more, realRecords: true, world: { project: { ...defaultProject, lines: ["web", "api"] }, records: ownerSaid } }) as any)
    ) as Effect.Effect<unknown>, 60_000)

const refusedWith = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(run), (refused) => refused as unknown as { readonly rule: string; readonly says: string; readonly satisfy: string })
const recordOf = (id: string) => Effect.map(Effect.flatMap(Records, (records) => records.get("architecture", id)), ({ value }) => value)
/** The text of a record with the two lines that a program changes taken out. */
const without = (text: string | undefined, ...keys: ReadonlyArray<string>) => text?.split("\n").filter((line) => !keys.some((key) => line.startsWith(`${key}: `))).join("\n")
const lastCommit = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  const git = yield* Git
  const [last] = yield* git.log(path, "mstack/records", { limit: 1 })
  const stdout = yield* git.run(path, ["show", "--name-only", "--format=", last!.commit])
  return { subject: last!.subject, paths: stdout.trim().split("\n").sort() }
})
const condition = (says: string) => ({ says, source: "the law of the country", affects: ["data-storage"] })

describe("a target", () => {
  test("is asked, handed over and decided, and its file appears with the decision", Effect.gen(function*() {
    const id = yield* asked("target", cto, { kind: "target" })
    expect(yield* header("architecture", id)).toMatchObject({ kind: "target", stage: null, level: 1, points: [] })
    yield* puts(id, "customer-key", pointText([{ at: "goal", state: "closed" }], { door: true }))
    yield* passes(id, { points: ["customer-key"], target: targetText(), conditions: [condition("A file is kept five years.")] })
    expect((yield* header("architecture-point", "customer-key")).decided).toBeNull()

    expect(yield* decides(id, cto)).toMatchObject({ id, state: "decided" })
    expect(yield* lastCommit).toEqual({
      subject: `Decide the architecture ${id}`,
      paths: [`architecture/adr/${id}.md`, "architecture/points/customer-key.md", "architecture/target.md"]
    })
    const file = yield* inGit("architecture-target")
    expect(file).toContain("## The doors\nThe key of a customer.\n")
    expect(yield* header("architecture-target")).toMatchObject({
      rev: 1,
      from: id,
      stage: null,
      conditions: [{ id: "c1", says: "A file is kept five years.", source: "the law of the country", affects: ["data-storage"], at: "2026-12-23" }]
    })
    expect((yield* header("architecture-point", "customer-key")).decided).toEqual([{ at: "goal", state: "closed" }])
    expect(yield* (yield* Records).check()).toEqual([])
  }))

  test("that is decided after another one supersedes it, and only its state changes", Effect.gen(function*() {
    const first = yield* target()
    const before = yield* inGit("architecture", first)
    const second = yield* target({ target: targetText({ rev: 1, goal: "Que lo use todo el país" }) }, "target-again")
    const after = yield* inGit("architecture", first)
    expect(after).not.toBe(before)
    expect(after).toContain("state: superseded")
    expect(without(after, "state", "rev")).toBe(without(before, "state", "rev"))
    expect(yield* header("architecture", second)).toMatchObject({ state: "decided", takes_place_of: first })
    expect(yield* header("architecture-target")).toMatchObject({ rev: 2, from: second, goal: "Que lo use todo el país" })
  }))
})

describe("a stage", () => {
  const first = (given: object = {}) => decided("first-stage", infra, { kind: "stage", stage: "1-launch" }, { stage: stageText(1), ...given })

  test("that is the next one waits, and one for the same stage takes the place of the one before", Effect.gen(function*() {
    yield* target()
    const launch = yield* first()
    const before = yield* inGit("architecture", launch)
    yield* decided("growth", infra, { kind: "stage", stage: "2-growth" }, { stage: stageText(2) })
    expect(yield* header("architecture-stage", "2-growth")).toMatchObject({ state: "next" })
    expect(yield* header("architecture-target")).toMatchObject({ rev: 2, stage: "1-launch" })

    const again = yield* decided("launch-again", infra, { kind: "stage", stage: "1-launch" }, { stage: stageText(1, { rev: 1, serves: { says: "Two firms use it", source: "status" } }) })
    expect(yield* header("architecture-stage", "1-launch")).toMatchObject({ rev: 2, state: "current", from: again, serves: { says: "Two firms use it" } })
    expect(yield* header("architecture", again)).toMatchObject({ takes_place_of: launch, stage: "1-launch" })
    expect(without(yield* inGit("architecture", launch), "state", "rev")).toBe(without(before, "state", "rev"))
    expect(yield* header("architecture", launch)).toMatchObject({ state: "superseded" })
  }))

  test("a condition that a new target leaves out stays, with its id", Effect.gen(function*() {
    yield* target({ conditions: [condition("A file is kept five years.")] })
    const [had] = (yield* header("architecture-target")).conditions
    yield* target({ target: targetText({ rev: 1 }), conditions: [condition("A notice is sent once.")] }, "target-two")
    expect((yield* header("architecture-target")).conditions).toMatchObject([had, { id: "c2", says: "A notice is sent once." }])
    // The same one may affect more
    yield* target({ target: targetText({ rev: 2, conditions: [{ ...had, id: "c9", affects: ["networking"] }] }) }, "target-three")
    expect((yield* header("architecture-target")).conditions).toMatchObject([{ ...had, affects: ["data-storage", "networking"] }, { id: "c2" }])
  }))

})

describe("what somebody else writes between the read and the write", () => {
  /** `other` writes once, before `run` acquires the records lock. */
  const between = <A, E, R, B, F, S>(run: Effect.Effect<A, E, R>, other: Effect.Effect<B, F, S>) =>
    Effect.gen(function*() {
      const records = yield* Records
      const context = yield* Effect.context<S>()
      let writes = 0
      const before = Effect.suspend(() => {
        if (writes > 0) return Effect.void
        writes++
        return Effect.asVoid(Effect.orDie(Effect.provide(Effect.provideService(other, Records, records), context)))
      })
      return yield* Effect.provideService(run, Records, {
        ...records,
        write: (order) => Effect.andThen(before, records.write(order)),
        writeFrom: (make) => Effect.andThen(before, records.writeFrom(make))
      }).pipe(Effect.ensuring(Effect.sync(() => { expect(writes).toBe(1) })))
    })
  const both = Effect.gen(function*() {
    const change = yield* asked("notices")
    yield* passes(change, { conditions: [condition("A notice is sent once.")] })
    const first = yield* asked("target", cto, { kind: "target" })
    yield* passes(first, { target: targetText() })
    return { change, first }
  })

  test("the first target keeps the condition of a change that is decided meanwhile", Effect.gen(function*() {
    const { change, first } = yield* both
    expect(yield* between(decides(first, cto), decides(change))).toMatchObject({ state: "decided" })
    expect(yield* header("architecture", change)).toMatchObject({ state: "decided" })
    expect(yield* header("architecture-target")).toMatchObject({ rev: 1, conditions: [{ id: "c1", says: "A notice is sent once." }] })
  }))

  test("a change puts its condition in the first target, that is decided meanwhile", Effect.gen(function*() {
    const { change, first } = yield* both
    expect(yield* between(decides(change), decides(first, cto))).toMatchObject({ state: "decided" })
    expect(yield* header("architecture", first)).toMatchObject({ state: "decided" })
    expect(yield* header("architecture-target")).toMatchObject({ rev: 2, conditions: [{ id: "c1", says: "A notice is sent once." }] })
  }))

  test("a point is not left of an architecture that is dropped while its architect writes it", Effect.gen(function*() {
    const id = yield* asked("notices")
    expect(yield* refusal(between(puts(id, "notice-twice", pointText([{ at: "today", state: "closed" }])), drops(id)))).toBe("not-your-record")
    expect(yield* find("architecture-point", "notice-twice")).toBeUndefined()
    const other = yield* asked("receipts")
    yield* between(drops(other), puts(other, "receipt-lost", pointText([{ at: "today", state: "closed" }])))
    expect(yield* find("architecture-point", "receipt-lost")).toBeUndefined()
  }))

  test("a target is not handed over on a `rev` that is not the one any more", Effect.gen(function*() {
    yield* target()
    const change = yield* asked("notices")
    yield* passes(change, { conditions: [condition("A notice is sent once.")] })
    const next = yield* asked("target-again", cto, { kind: "target" })
    expect(yield* refusal(between(submits(architectOf(next), next, { target: targetText({ rev: 1 }) }), decides(change)))).toBe("other-rev")
    expect(yield* header("architecture", next)).toMatchObject({ state: "drafting" })
  }))

  test("two processes at once lose no condition", Effect.gen(function*() {
    const { change, first } = yield* both
    const world = yield* Computer
    const processes = yield* Processes
    const decision = yield* approveTarget(first)
    const go = (by: Address, id: string) =>
      processes.run(process.execPath, [join(import.meta.dirname, "fixtures/decides-one.ts"), world.project, by, id, "It is enough", by === cto ? decision : ""], { cwd: world.project, env: world.env, cleanEnv: true })
    const done = yield* Effect.all([go(web, change), go(cto, first)], { concurrency: 2 })
    expect(done.map(({ exitCode, stderr }) => [exitCode, stderr])).toEqual([[0, ""], [0, ""]])
    expect((yield* header("architecture-target")).conditions).toMatchObject([{ id: "c1", says: "A notice is sent once." }])
  }), { realStore: true })
})

describe("a decision that was cut", () => {
  test("after the commit is finished by the next start, and by a second call", Effect.gen(function*() {
    yield* target()
    const id = yield* asked("notices")
    const next = yield* asked("target-again", cto, { kind: "target" })
    yield* passes(id, { conditions: [condition("A notice is sent once.")] })
    yield* passes(next, { target: targetText({ rev: 1 }) })
    yield* news(next)
    const store = yield* Store
    // The process ends when it goes to the store, that is after the commit
    const cut = Effect.provideService(decides(id), Store, { ...store, transaction: () => Effect.interrupt } as never)
    expect((yield* Effect.exit(cut))._tag).toBe("Failure")
    expect(yield* header("architecture", id)).toMatchObject({ state: "decided" })
    expect(yield* header("architecture-target")).toMatchObject({ rev: 2 })
    expect(yield* news(next)).toEqual([])

    // Only the other proposal remains owed after a cut and retry
    expect((yield* owedOf("pending")).map(({ address }) => address)).toEqual([cto])
    yield* decides(id)
    expect((yield* header("architecture-target")).rev).toBe(2)
  }))
})

describe("a process that is killed while it decides", () => {
  for (const moment of ["before", "after"] as const) {
    test(`${moment} each thing that it does with git leaves all of it or nothing, and the next start finishes it`, Effect.gen(function*() {
      yield* target()
      const id = yield* asked("notices")
      yield* puts(id, "notice-twice", pointText([{ at: "today", state: "closed" }]))
      const next = yield* asked("target-again", cto, { kind: "target" })
      yield* passes(id, { points: ["notice-twice"], conditions: [condition("A notice is sent once.")] })
      yield* passes(next, { target: targetText({ rev: 1 }) })
      yield* news(next)
      const world = yield* Computer
      const processes = yield* Processes
      let wasCut = false
      yield* killedAtEach(world.root, world.env, moment, (env) =>
        Effect.gen(function*() {
          const { exitCode, stderr } = yield* processes.run(process.execPath, [join(import.meta.dirname, "fixtures/decides-one.ts"), world.project, web, id, "It is enough"], { cwd: world.project, env, cleanEnv: true })
          const { state } = yield* header("architecture", id)
          const isDecided = state === "decided"
          expect((yield* header("architecture-target")).rev, stderr).toBe(isDecided ? 2 : 1)
          expect((yield* header("architecture-point", "notice-twice")).decided).toEqual(isDecided ? [{ at: "today", state: "closed" }] : null)
          if (exitCode !== 0 && isDecided) {
            wasCut = true
            // What the supervisor owes when it starts, with nobody that calls again
            expect((yield* owedOf("pending")).map(({ address }) => address)).toEqual([cto])
          }
          return exitCode !== 0
        }))
      expect(wasCut).toBe(true)
    }), { realStore: true })
  }
})

describe("the points of one that ends", () => {
  test("go back to their last decision when it is dropped, or are taken out", Effect.gen(function*() {
    const first = yield* asked("notices")
    yield* puts(first, "notice-twice", pointText([{ at: "today", state: "closed" }], { irreversible: true, rests_on: ["src/dates.txt"] }))
    yield* passes(first, { points: ["notice-twice"] })
    yield* decides(first)
    const before = yield* inGit("architecture-point", "notice-twice")

    const id = yield* asked("notices-again")
    yield* puts(id, "notice-twice", pointText([{ at: "today", state: "open" }], { novel: true }, "Another way."), 2)
    yield* puts(id, "receipt-lost", pointText([{ at: "today", state: "closed" }]))
    expect(yield* header("architecture-point", "notice-twice")).toMatchObject({ from: id, novel: true, decided: [{ at: "today", state: "closed" }] })
    yield* drops(id)
    expect((yield* lastCommit).paths).toEqual([`architecture/adr/${id}.md`, "architecture/points/notice-twice.md", "architecture/points/receipt-lost.md"])
    const after = yield* inGit("architecture-point", "notice-twice")
    expect(without(after, "rev")).toBe(without(before, "rev"))
    expect(after).toContain("rev: 4\n")
    expect(yield* inGit("architecture-point", "receipt-lost")).toBeUndefined()
    expect(yield* drops(id)).toMatchObject({ state: "superseded" })
  }))
})

describe("`record put` of a point", () => {
  test("is of the architect whose architecture works on it, while it is its turn", Effect.gen(function*() {
    const id = yield* asked("notices")
    const text = pointText([{ at: "today", state: "closed" }], { from: "2026-12-01-other", decided: [{ at: "today", state: "closed" }] })
    yield* puts(id, "notice-twice", text)
    // Whose it is, and what holds, are not of who writes it
    expect(yield* header("architecture-point", "notice-twice")).toMatchObject({ from: id, decided: null })
    const other = yield* asked("receipts")
    expect(yield* refusedWith(puts(other, "notice-twice", text, 1))).toMatchObject({ rule: "not-your-record", satisfy: expect.stringContaining("line-cto/web") })
    expect(yield* refusal(submits(architectOf(other), other, { points: ["notice-twice"] }))).toBe("not-your-record")

    yield* submits(architectOf(id), id, { points: ["notice-twice"] })
    expect(yield* puts(id, "notice-twice", pointText([{ at: "today", state: "closed" }], {}, "Two lines."), 1)).toMatchObject({ rev: 2 })
    yield* submits(architectOf(id), id, { points: ["notice-twice"] })
    yield* decides(id)
    expect(yield* refusal(puts(id, "notice-twice", text, 3))).toBe("not-your-record")
    // It was decided, so the next one that needs it takes it
    expect(yield* puts(other, "notice-twice", text, 3)).toMatchObject({ rev: 4 })
  }))

  test("is refused to everybody else, and a target or a stage to all", Effect.gen(function*() {
    const put = (by: string, kind: string, id: string, text: string) =>
      refusal(Effect.andThen(pass("1 minute"), one(Address.make(by), record, "put", { kind, id, rev: 0, record: text })))
    const id = DatedId.make("2026-12-23-notices")
    const states = [{ at: "today", state: "closed" }]
    expect(yield* put("general-cto", "architecture-point", "notice-twice", pointText(states, { from: id, decided: null }))).toBe("not-your-record")
    const whole = targetText({ from: id, rev: 1, stage: null })
    expect(yield* put("general-cto", "architecture-target", "", whole)).toBe("not-your-record")
    expect(yield* put("general-cto", "architecture-stage", "1-launch", stageText(1, { from: id, rev: 1 }))).toBe("not-your-record")
  }))
})

describe("the text of a file inside of an architecture", () => {
  it("has a fence that nothing in it closes", () => {
    expect(inBlock("a\n```ts\nb\n```\n")).toBe("\n````markdown\na\n```ts\nb\n```\n````\n")
    expect(inBlock("a")).toBe("\n```markdown\na\n```\n")
  })

  test("comes out as it went in", Effect.gen(function*() {
    const doors = "The key.\n\n```yaml\n## The doors\nkey: number\n```\n\n````\n```\n````"
    yield* target({ target: targetText({}, { "The doors": doors }) })
    expect(yield* inGit("architecture-target")).toContain(`## The doors\n${doors}\n## The way there\n`)
  }))
})
