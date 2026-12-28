import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass } from "../../../test/support/clock.ts"
import { startingRecords } from "../../../test/support/world.ts"
import { layerDuties } from "../../core/duties/index.ts"
import { layerGuidance } from "../../core/guidance/index.ts"
import { Address } from "../../core/schema/address.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { readMessageBody } from "../../core/schema/message-text.ts"
import type { MessageKind } from "../../core/schema/messages.ts"
import { Slug, Uuid } from "../../core/schema/ids.ts"
import { Sessions } from "../../core/services/host.ts"
import type { EndOfTurn } from "../../core/services/host.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"
import { Store } from "../../core/services/store.ts"
import { abandons, approves, as, directs, handOver, itemFile, layerTeam, named, openChange, passes, refusal, reviewerOf, runChecks, submitted, verdict, write, writerOf } from "../../core/stages/fixtures/team.ts"
import direct from "../../programs/direct.ts"
import send from "../../programs/send.ts"
import { AtWork } from "./at-work.ts"
import { closeEnded } from "./close-ended.ts"
import { turnEnds, world } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { recover } from "./recover.ts"

// A CTO and a writer that go round: who stops them, and who is told. The programs (`open`, `submit`, `review`, `direct`,
// `merge`), the stages, the duties, the guidance, git and the supervisor (`giveAll`, how a turn ends, the passing up) are
// the real ones. Only dsh, the bus and the models are of the test: a turn ends when the test says so.

const well: EndOfTurn = { _tag: "Ended" }
const general = Address.make("general-cto")
const controller = Address.make("controller")
const change = "late"
const writer = writerOf(change)
const limit = 2

/** The real duties and guidance go over the ones of the two fixtures, and the team over the unused ones of the supervisor. */
const layerFor = (lines: readonly [string, ...ReadonlyArray<string>] = ["web"], { layer } = world({ opens: true })) => {
  const files = { ...itemFile({ line: "web" }), "project.yaml": startingRecords({ lines: lines as never })["project.yaml"]! }
  // `fresh`: the team has one already, that was made over the duties of its fixture
  return Layer.fresh(layerGuidance).pipe(
    Layer.provideMerge(layerDuties),
    Layer.provideMerge(layerTeam({ records: { files } })),
    Layer.provideMerge(layer)
  )
}

/** The bus: each message gets to who it is for, and to who has its copy. */
const travels = Effect.gen(function*() {
  const store = yield* Store
  const arrived = new Set((yield* store.rows("inbox")).map(({ address, message }) => `${address} ${message}`))
  for (const row of yield* store.rows("outbox")) {
    for (const address of [row.address, ...(row.copy_to === null ? [] : [row.copy_to])]) {
      if (arrived.has(`${address} ${row.message}`)) continue
      yield* store.transaction((tx) =>
        tx.insert("inbox", {
          message: row.message,
          address,
          kind: row.kind,
          subject: row.subject,
          from_address: row.from_address,
          reply_to: null,
          wakes: address === row.address ? row.wakes : "no",
          state: "waiting",
          given_to: null,
          attempts: 0,
          body_path: row.body_path,
          body_sha256: row.body_sha256,
          at: tx.at
        }))
    }
  }
})
const round = Effect.andThen(giveAll, Effect.andThen(travels, giveAll))

/** Whether an address was given a turn that did not end yet, or has a goal, and then dsh starts the next round by itself. */
const isAtWork = Effect.fnUntraced(function*(address: Address) {
  const row = yield* (yield* Store).row("session", { address, state: { not: "ended" } })
  return row !== undefined && (row.state === "busy" || (yield* AtWork).goals.has(row.id))
})

/** The writer has all the turns that the supervisor gives it, says each time that it is done, and does nothing. */
const saysItIsDone = (address: Address) =>
  Effect.gen(function*() {
    let turns = 0
    yield* round
    while (yield* isAtWork(address)) {
      if (turns > 50) return yield* Effect.die("it has turns for ever")
      yield* pass("1 minute")
      yield* turnEnds(address, well)
      turns += 1
      yield* round
    }
    return turns
  })

/** The CTO has its turn, and directs. Gives why it could not, if so. */
const directsAgain = (by: Address, at: number) =>
  Effect.gen(function*() {
    const did = yield* refusal(directs(change, { text: `Go on with it, ${at}` }, by))
    if (yield* isAtWork(by)) yield* turnEnds(by, well)
    return did
  })

/** Who directs does nothing more. The one above has to hear of the round, and once. */
const aboveHearsOnce = Effect.fnUntraced(function*(by: Address) {
  yield* saysItIsDone(by)
  yield* saysItIsDone(by)
  const above = by === general ? controller : general
  const heard = (yield* (yield* Store).rows("outbox", { address: above })).map(({ kind }) => kind)
  expect(heard, `what ${above} heard of it`).toHaveLength(1)
})

/** Its first submission passed its review and its checks, so it can enter the queue. */
const passesOnce = Effect.gen(function*() {
  yield* openChange(change)
  yield* write(change, { "src/dates.txt": "ok\n" })
  yield* submitted(change)
  yield* passes(change)
  yield* runChecks(named(change), "full")
  expect((yield* (yield* Stages).of(named(change))).stage).toBe("approving")
})

const bodiesOf = <K extends MessageKind>(kind: K, address?: Address) =>
  Effect.gen(function*() {
    const store = yield* Store
    const rows = yield* store.rows("outbox", { kind, ...(address === undefined ? {} : { address }) })
    return yield* Effect.forEach(rows, (one) => Effect.flatMap(store.readText({ path: one.body_path, sha256: one.body_sha256 }), (text) => Effect.fromResult(readMessageBody(kind, text))))
  })

const line = Address.make("line-cto/web")
const ctos = [{ cto: general, lines: ["web"] }, { cto: line, lines: ["web", "api"] }] as const

describe("a CTO and a writer that go round", () => {
  it.effect("as `all-027`: its review had passed, the line CTO directs, and the writer hands nothing over", () =>
    Effect.gen(function*() {
      yield* passesOnce
      expect(yield* directsAgain(line, 0)).toMatchObject({ did: { stage: "writing" } })
      // The writer agrees that nothing is missing, and the CTO too. Each refusal says how that is said to mstack
      const [submits, merges] = [yield* Effect.flip(handOver(change)), yield* Effect.flip(approves(change))]
      expect([submits, merges].map((one) => (one as { readonly rule?: string }).rule)).toEqual(["no-new-commit", "given-back"])
      for (const one of [submits, merges]) {
        for (const way of ["git commit --allow-empty", "abandon late", "open <a new name> --replaces late"]) expect(String((one as { readonly satisfy?: string }).satisfy)).toContain(way)
      }
      for (let at = 1; at < limit; at += 1) {
        yield* saysItIsDone(writer)
        yield* directsAgain(line, at)
      }
      yield* saysItIsDone(writer)
      const told = yield* bodiesOf("duty.escalated", line)
      expect(told.map(({ owed }) => /it was directed (once|\d+ times), and the review of its last commit had passed/.exec(owed)?.[1]).sort()).toEqual(["2 times", "once"])
      for (const { again } of told) expect(again).toBe("mstack direct late, or end it with `abandon late`, or another approach with `open <a new name> --replaces late`")
      expect((yield* bodiesOf("duty", writer)).every(({ text }) => text.includes("git commit --allow-empty"))).toBe(true)
      yield* aboveHearsOnce(line)
      yield* aboveHearsOnce(general)
      const [last] = yield* bodiesOf("duty.escalated", controller)
      expect(last!.owed).toContain("Ya se dieron indicaciones 2 veces, y la última revisión había pasado")
    }).pipe(Effect.provide(layerFor())), 300_000)

  it.effect("the writer hands over each time something that does not help, its review passes, and the CTO directs", () =>
    Effect.gen(function*() {
      yield* passesOnce
      for (let rounds = 0; rounds <= limit; rounds += 1) {
        expect(yield* bodiesOf("notice", controller)).toHaveLength(0)
        yield* directsAgain(general, rounds)
        yield* write(change, { "src/dates.txt": `ok ${rounds}\n` })
        yield* submitted(change)
        yield* passes(change)
        yield* runChecks(named(change), "full")
        yield* round
      }
      expect(yield* bodiesOf("notice", controller)).toHaveLength(1)
    }).pipe(Effect.provide(layerFor())), 300_000)

  it.effect("the way out of a `direct` that nobody needed is a commit with nothing in it", () =>
    Effect.gen(function*() {
      yield* passesOnce
      yield* directsAgain(general, 0)
      expect(yield* refusal(handOver(change))).toBe("no-new-commit")
      expect(yield* refusal(approves(change))).toBe("given-back")
      yield* write(change, {})
      // The same tree has its checks, so nobody runs them again
      yield* handOver(change)
      expect((yield* (yield* Stages).of(named(change))).stage).toBe("reviewing")
    }).pipe(Effect.provide(layerFor())), 300_000)

  it.effect("the line CTO is given the stopped review again after a restart", () => {
    const fixture = world({ opens: true })
    return Effect.gen(function*() {
      const store = yield* Store
      const reviewer = reviewerOf(change)
      const writerMail = { address: writer, subject: named(change), wakes: "yes" } as const
      const failReview = verdict(change, { verdict: "fail", findings: [{ id: "f1", text: "The 31st gives the 30th." }] })
      const submitAndRead = (submission: number) => Effect.gen(function*() {
        yield* write(change, { "src/dates.txt": `no ${submission}\n` })
        yield* submitted(change)
        yield* turnEnds(writer, well)
        yield* round
        const reading = yield* store.row("review", { subject_kind: "change", subject: Slug.make(change), state: "running" })
        expect(reading).toMatchObject({ submission, round: submission })
      })
      yield* openChange(change)
      yield* round
      expect(yield* store.row("inbox", { ...writerMail, kind: "change.assigned" })).toMatchObject({ state: "given" })
      yield* submitAndRead(1)
      yield* failReview
      yield* turnEnds(reviewer, well)
      yield* closeEnded
      yield* round
      expect(yield* store.row("inbox", { ...writerMail, kind: "review.failed" })).toMatchObject({ state: "given" })
      yield* submitAndRead(2)
      expect(yield* store.row("inbox", { ...writerMail, kind: "review.failed" })).toMatchObject({ state: "done" })
      expect(yield* store.rows("inbox", { ...writerMail, state: { in: ["waiting", "given"] } })).toEqual([])
      expect(yield* isAtWork(writer)).toBe(false)
      const writerWakeIds = Effect.map(store.rows("outbox", writerMail), (messages) => messages.map(({ message }) => message).toSorted())
      const beforeHold = yield* writerWakeIds
      expect(yield* failReview).toMatchObject({ round: 2, next: line })
      yield* turnEnds(reviewer, well)
      yield* closeEnded
      const [handoff] = yield* bodiesOf("duty", line)
      expect(handoff?.text).toContain("f1: The 31st gives the 30th.")
      const notice = (yield* store.row("outbox", { kind: "duty", address: line, subject: named(change) }))!
      const isResolution = ({ duty }: { readonly duty: { readonly subject: string; readonly kind: string } }) =>
        duty.subject === change && duty.kind === "resolve-review"
      const tasks = yield* round
      expect(tasks.filter(isResolution)).toMatchObject([{ who: line, id: notice.message, duty: { attempt: 0 } }])
      const inbox = { address: line, message: notice.message }
      expect(yield* store.row("inbox", inbox)).toMatchObject({ state: "given", attempts: 0 })
      expect(tasks.filter(({ who, duty }) => who === writer || duty.address === writer)).toEqual([])
      expect(yield* writerWakeIds).toEqual(beforeHold)
      expect(yield* isAtWork(writer)).toBe(false)
      expect(yield* refusal(directs(change, { text: "Read it again." }, line))).toBe("nothing-to-direct")
      expect(yield* refusal(approves(change))).toBe("no-review")

      fixture.open.clear()
      yield* recover
      expect(yield* store.row("inbox", inbox)).toMatchObject({ state: "waiting", attempts: 1 })
      expect((yield* round).filter(isResolution)).toMatchObject([{ who: line, id: notice.message, duty: { attempt: 0 } }])
      expect(yield* store.row("inbox", inbox)).toMatchObject({ state: "given", attempts: 1 })
      expect(yield* bodiesOf("duty", line)).toEqual([handoff])
      yield* abandons(change, {}, line)
      yield* turnEnds(line, well)
      expect((yield* round).filter(isResolution)).toEqual([])
      expect((yield* store.row("inbox", inbox))?.state).toBe("done")
    }).pipe(Effect.provide(layerFor(["web", "api"], fixture)))
  }, 300_000)

  it.effect("reopens the same independent confirmation after two startup failures and an intact-store restart", () => {
    const fixture = world({ opens: true })
    return Effect.gen(function*() {
      const store = yield* Store
      const reviewer = reviewerOf(change)
      const subject = Slug.make(change)
      const cause = "the reviewer executable could not start: test worker unavailable"
      const sessions = yield* Sessions
      let attempts = 0
      const failOpen = Effect.provideService(round, Sessions, {
        ...sessions,
        open: (plan) => plan.address === reviewer && ++attempts <= 2
          ? Effect.fail(new Unavailable({ needs: "the independent reviewer", says: cause }))
          : sessions.open(plan)
      })
      yield* openChange(change)
      yield* round
      for (const number of [1, 2]) {
        yield* write(change, { "src/dates.txt": `The 31st gives ${27 + number}\n` })
        yield* submitted(change)
        yield* turnEnds(writer, well)
        yield* round
        expect(yield* verdict(change, { verdict: "fail", findings: [{ id: "f1", text: "The 31st gives the wrong date." }] })).toMatchObject({ round: number })
        yield* turnEnds(reviewer, well)
        yield* closeEnded
        yield* round
      }
      const failed = yield* store.row("review", { subject, submission: 2, state: "failed" })
      const submittedBefore = yield* store.row("submission", { change: named(change), number: 2 })
      if (failed === undefined || submittedBefore === undefined) throw new Error("The two failed readings should be kept")
      yield* directs(change, { text: `change-correction/${change}/2/${submittedBefore.commit}/${failed.id}\nf1: Keep the 31st.` }, line)
      yield* round
      const corrected = yield* write(change, { "src/dates.txt": "The 31st gives the 31st\n" })
      expect(yield* submitted(change)).toMatchObject({ number: 3, commit: corrected, checks: "passed" })
      yield* turnEnds(writer, well)
      yield* failOpen
      yield* pass("1 minute")
      yield* failOpen
      const stopped = yield* store.rows("review", { subject, submission: 3, state: "stopped" })
      expect(stopped).toHaveLength(2)
      for (const { session } of stopped) {
        expect(yield* store.row("session", { id: session })).toMatchObject({ end_reason: expect.stringContaining(cause) })
      }
      fixture.open.clear()
      yield* recover
      yield* pass("1 minute")
      yield* round
      const attempt = yield* store.row("review", { subject, submission: 3, state: "running" })
      if (attempt === undefined) throw new Error("Restart should start the independent confirmation")
      expect(attempt).toMatchObject({ round: 2, scope: "repair" })
      expect(attempt.session).not.toBe(failed.session)
      expect(yield* store.row("session", { address: reviewer, id: attempt.session })).toMatchObject({ wanted: "run" })
      expect(fixture.said.join("\n")).toContain(cause)
      expect(yield* verdict(change, { verdict: "pass", answers: [{ row: "f1", ran: "The 31st remains the 31st." }] })).toMatchObject({ round: 2 })
      expect(yield* runChecks(named(change), "full")).toBe("passed")
      expect(yield* approves(change)).toMatchObject({ by: "supervisor", commit: corrected })
    }).pipe(Effect.provide(layerFor(["web", "api"], fixture)))
  }, 300_000)

  for (const { cto, lines } of ctos) {
    it.effect(`the writer hands nothing over, ${cto} directs each time, and the one above hears each time that the limit is reached again`, () =>
      Effect.gen(function*() {
        const store = yield* Store
        yield* openChange(change)
        const heard = cto === general ? bodiesOf("notice", controller) : bodiesOf("flag", general)
        const counts: Array<number> = []
        for (let at = 1; at <= 12; at += 1) {
          yield* saysItIsDone(writer)
          if (cto === general) yield* saysItIsDone(line)
          expect(yield* directsAgain(cto, at), `the direction ${at}`).toMatchObject({ did: { to: "writer" } })
          counts.push((yield* heard).length)
        }
        expect(counts).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5])
        if (cto === general) {
          const notices = yield* (yield* Records).list("notice")
          expect(notices.map(({ value }) => value.header.kind)).toEqual(["stopped", "stopped", "stopped", "stopped", "stopped"])
          const texts = notices.map(({ text }) => text).join("\n")
          for (const count of [2, 4, 6, 8, 10]) {
            for (const words of [`ya volvió ${count} veces`, `«Go on with it, ${count + 1}»`, "`late`"]) expect(texts).toContain(words)
          }
        } else {
          const texts = (yield* store.rows("flag")).map(({ text_path: path, text_sha256: sha256 }) => store.readText({ path, sha256 }))
          const flags = yield* Effect.all(texts)
          for (const count of [2, 4, 6, 8, 10]) {
            const text = flags.find((one) => one.includes(`late had ${count} rounds`))
            expect(text).toContain(`late had ${count} rounds with its writer, and line-cto/web directs it once more. It used`)
            expect(text).toContain(`Go on with it, ${count + 1}`)
          }
        }
      }).pipe(Effect.provide(layerFor(lines))), 300_000)

    it.effect(`and once when ${cto} was cut in it, or asks twice for the same`, () =>
      Effect.gen(function*() {
        const store = yield* Store
        yield* openChange(change)
        for (let at = 1; at <= limit; at += 1) {
          yield* saysItIsDone(writer)
          if (cto === general) yield* saysItIsDone(line)
          yield* directsAgain(cto, at)
        }
        yield* saysItIsDone(writer)
        if (cto === general) yield* saysItIsDone(line)
        const given = { change, text: "One more, for the zone" }
        const asked = { requestId: Uuid.make("00000000-0000-4000-8000-000000000001") }
        const cut: typeof store = { ...store, transaction: (body) => store.transaction((tx) => Effect.andThen(body(tx), Effect.die("the process ended"))) }
        yield* Effect.exit(as(cto, direct, given, asked).pipe(Effect.provideService(Store, cut)))
        expect(yield* store.rows("direction")).toHaveLength(limit)
        yield* pass("1 minute")
        const did = yield* as(cto, direct, given, asked)
        expect(yield* as(cto, direct, given, asked)).toEqual(did)
        expect(yield* store.rows("direction")).toHaveLength(limit + 1)
        expect(cto === general ? yield* bodiesOf("notice", controller) : yield* bodiesOf("flag", general)).toHaveLength(1)
        expect(yield* (yield* Records).list("notice")).toHaveLength(cto === general ? 1 : 0)
      }).pipe(Effect.provide(layerFor(lines))), 300_000)
  }

  it.effect("a CTO does not go round the limit with `send`", () =>
    Effect.gen(function*() {
      yield* openChange(change)
      yield* saysItIsDone(writer)
      const [told] = yield* (yield* Store).rows("outbox", { kind: "duty.escalated", address: line })
      expect(yield* refusal(as(line, send, { address: writer, reply_to: told!.message, text: "Go on" }))).toBe("direct-it")
      expect(yield* (yield* Store).rows("duty_state", { passed_to: line })).toHaveLength(1)
    }).pipe(Effect.provide(layerFor())), 300_000)
})
