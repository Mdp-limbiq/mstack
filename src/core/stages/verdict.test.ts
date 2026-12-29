import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import type { Caller } from "../program/caller.ts"
import { change, opens } from "../accounts/fixtures/team.ts"
import { one } from "../architectures/fixtures/programs.ts"
import { requestRisk } from "../architectures/risk.ts"
import { layerDuties } from "../duties/index.ts"
import { architectureFile, base, changeFile, facturas, requestFile, reviewed, submitted as keptSubmission, uuid, valuesOf } from "../guidance/fixtures/facturas.ts"
import { expectedOf, layerGuidance } from "../guidance/index.ts"
import { Address } from "../schema/address.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import { BatchId, DatedId, Sha256, Slug, Time, TreeKey, Uuid } from "../schema/ids.ts"
import type { Commit } from "../schema/ids.ts"
import { backlogRecord } from "../schema/records/backlog.ts"
import { printRecord } from "../schema/records/index.ts"
import { Duties } from "../services/duties.ts"
import { Guidance } from "../services/guidance.ts"
import { Git, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import { Checks, Tree } from "../services/tree.ts"
import { Workspaces } from "../services/workspaces.ts"
import { suiteOf } from "../tree/batch.ts"
import { layerAdmission } from "../tree/fixtures/host.ts"
import { whereNow } from "../tree/folder.ts"
import { pass as mergeQueue, recoverPublish } from "../tree/pass.ts"
import { needsFull } from "./facts/last.ts"
import { readFacts } from "./facts/read.ts"
import { layerStages } from "./index.ts"
import { verdictText } from "./say/kept.ts"
import { ctoOf } from "./say/who.ts"
import { giveVerdict } from "./work/verdict.ts"
import { startingRecords } from "../../../test/support/world.ts"
import { putBack } from "../../dsh/supervisor/put-back.ts"
import direct from "../../programs/direct.ts"
import open from "../../programs/open.ts"
import record from "../../programs/record.ts"
import review from "../../programs/review.ts"
import send from "../../programs/send.ts"
import { pass, setClock } from "../../../test/support/clock.ts"
import {
  answers, approves, as, beginReview, call, Computer, cto, directs, fails, finding, handOver, itemFile, kindsOf, layerTeam, named, news, openChange, passes, refusal,
  reviewerOf, runChecks, sessionOf, someItems, stageOf, submitted, verdict, write, writerOf
} from "./fixtures/team.ts"

const team = (options: Parameters<typeof layerTeam>[0] = {}) => layerTeam({ records: { files: someItems }, ...options })
const good = { "src/dates.txt": "one\n" }

const reviewing = Effect.fnUntraced(function*(contents: Readonly<Record<string, string>> = good) {
  yield* openChange("late")
  yield* write("late", contents)
  yield* submitted("late")
  yield* news("late")
})
/** The questions that a `pass` with these answers is refused for. */
const unanswered = Effect.fnUntraced(function*(name: string, given: ReadonlyArray<unknown>) {
  const refused = yield* Effect.flip(verdict(name, { verdict: "pass", answers: given }))
  expect(refused).toMatchObject({ rule: "review-answers" })
  return [...(refused as { readonly says: string }).says.matchAll(/the question `([^`]+)`/g)].map(([, row]) => row)
})

const request = "2026-12-20-invoice-dates"
const forRequest = (risk?: string) => ({
  ...someItems,
  ...itemFile({ request }),
  ...requestFile(request, "An invoice", { state: "taken", items: ["WEB-001"], ...(risk === undefined ? {} : { risk }) })
})

describe("review refuses", () => {
  it.effect("a session that has no review, one that gave it, and who wrote the change", () =>
    Effect.gen(function*() {
      yield* reviewing()
      expect(yield* refusal(verdict("late", { verdict: "pass" }))).toBe("not-your-review")
      const { id } = yield* beginReview("late")
      yield* verdict("late", { verdict: "pass" })
      expect(yield* refusal(verdict("late", { verdict: "pass" }))).toBe("not-your-review")
      expect((yield* (yield* Store).row("review", { id }))?.state).toBe("passed")
    }).pipe(Effect.provide(team())))

  it.effect("the session that wrote it, whatever the row of the review says", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const { id } = yield* beginReview("late")
      const store = yield* Store
      const wrote = yield* sessionOf(writerOf("late"))
      const reader = yield* sessionOf(reviewerOf("late"))
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.update("session", { id: reader.id }, { state: "ended" })
          yield* tx.update("review", { id }, { session: wrote.id })
        }))
      const caller = { _tag: "Role", role: "reviewer", address: "reviewer/late", session: wrote.id, change: "late" } as const
      const { commit } = (yield* store.row("submission", { change: named("late") }))!
      expect(yield* refusal(call(review, caller, { verdict: "pass", answers }, { filled: { commit } }))).toBe("other-eyes")
    }).pipe(Effect.provide(team())))

  it.effect("a `pass` with no answers for a High-risk request", () =>
    Effect.gen(function*() {
      yield* reviewing({ "src/dates.ts": "const day = 30\n" })
      yield* beginReview("late")
      expect(yield* unanswered("late", [])).toEqual(["harm", "danger"])
      expect(yield* unanswered("late", answers.slice(0, 1))).toEqual(["danger"])
      expect(yield* verdict("late", { verdict: "pass" })).toMatchObject({ verdict: "pass" })
      // The same file for upkeep does not need those answers
      yield* openChange("dates", { item: "WEB-002" })
      yield* write("dates", { "src/dates.ts": "const day = 31\n" })
      yield* submitted("dates")
      yield* beginReview("dates")
      expect(yield* verdict("dates", { verdict: "pass", answers: [] })).toMatchObject({ verdict: "pass" })
    }).pipe(Effect.provide(team({ records: { files: forRequest("High") } }))))

  it.effect("a `fail` with nothing found, one id twice, and a key", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* beginReview("late")
      expect(yield* refusal(verdict("late", { verdict: "fail" }))).toBe("review-finding")
      expect(yield* refusal(verdict("late", { verdict: "pass", findings: [finding] }))).toBe("review-finding")
      expect(yield* refusal(verdict("late", { verdict: "fail", findings: [finding, finding] }))).toBe("review-finding-once")
      expect(yield* refusal(verdict("late", { verdict: "fail", findings: [{ ...finding, text: `ghp_${"a1B2".repeat(9)}` }] }))).toBe("no-key")
      expect(yield* stageOf("late")).toBe("reviewing")
    }).pipe(Effect.provide(team())))

  it.effect("a commit that is no longer the last one", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const { commit } = yield* beginReview("late")
      expect(yield* refusal(verdict("late", { verdict: "pass" }, { filled: { commit: "0".repeat(40) } }))).toBe("commit-moved")
      const store = yield* Store
      const last = (yield* store.row("submission", { change: named("late") }))!
      yield* store.transaction((tx) => tx.insert("submission", { ...last, number: 2 }))
      expect(yield* refusal(verdict("late", { verdict: "pass" }, { filled: { commit } }))).toBe("commit-moved")
    }).pipe(Effect.provide(team())))

  it.effect("blocks normal-use and rare irreversible failures but lists a recoverable rare case", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* beginReview("late")
      const findings = [
        { id: "wrong-day", text: "Ordinary export shows the previous day; retry with the correct date." },
        { id: "audit-missing", text: "Ordinary export deletes the original audit entry; there is no copy." },
        { id: "archive-lost", text: "An export just before midnight on leap day overwrites the signed archive with no copy." }
      ]
      const title = "Retry an invoice export after a disconnected printer comes back"
      expect(yield* verdict("late", { verdict: "fail", findings, backlog: [{ title, text: "Rare and recoverable by reconnecting and retrying." }] })).toMatchObject({ round: 1, verdict: "fail" })
      expect((yield* news("late")).filter(({ kind }) => kind === "review.failed").map(({ body }) => body.findings)).toEqual([findings])
      const listed = (yield* (yield* Records).list("backlog")).filter(({ value }) => value.header.state === "proposed")
      expect(listed.map(({ value }) => value.before.split("\n")[0])).toEqual([`# ${title}`])
    }).pipe(Effect.provide(team())))

  it.effect("an architecture, from who was opened to read a change", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const architecture = DatedId.make("2026-12-23-dates")
      expect(yield* refusal(as(reviewerOf("late"), review, { text: "It holds" }, { filled: { architecture } }))).toBe("not-your-review")
    }).pipe(Effect.provide(team())))
})

describe("review", () => {
  it.effect("lists nonblockers once and keeps the same item when an occurrence is reported", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const { id: reading } = yield* beginReview("late")
      const backlog = [
        { title: "The date of\nthe receipts", text: "A rare clock reset changes the display; reload to recover." },
        { title: "The hour", text: "The issue requires both audit writers to fail; the time of the signed export cannot be recovered." }
      ]
      const requestId = Uuid.make("00000000-0000-4000-8000-000000000003")
      const first = yield* verdict("late", { verdict: "pass", backlog }, { requestId })
      expect(first).toMatchObject({ verdict: "pass" })
      expect(yield* verdict("late", { verdict: "pass", backlog }, { requestId })).toEqual(first)
      const records = yield* Records
      const before = yield* records.list("backlog")
      const items = before.filter(({ value }) => value.header.state === "proposed")
      expect(items.map(({ id, value }) => [id, value.before.split("\n")[0], value.header.opens, value.header.line])).toEqual([
        ["WEB-006", "# The date of the receipts", "cto", "web"],
        ["WEB-007", "# The hour", "cto", "web"]
      ])
      const { id, value } = items[1]!
      const evidence = "In the synthetic export trial, both audit writers failed and the signed export had no recorded time."
      const text = yield* Effect.fromResult(printRecord(backlogRecord, {
        ...value, header: { ...value.header, state: "open", request: "upkeep" }, before: `${value.before.trimEnd()}\n\n${evidence}\n`
      }))
      yield* one(cto, record, "put", { kind: "backlog", id, rev: value.header.rev, record: text })
      const updated = yield* records.get("backlog", id)
      expect(updated.value.header).toMatchObject({ state: "open", request: "upkeep", rev: value.header.rev + 1 })
      expect(updated.value.before).toContain(`Found by the review ${reading} of \`late\`.`)
      expect(updated.value.before).toContain(evidence)
      expect((yield* records.list("backlog")).map(({ id }) => id)).toEqual(before.map(({ id }) => id))
    }).pipe(Effect.provide(team())))

  it.effect("the CTO is told when the reviewer had the model of the writer", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* runChecks(named("late"), "full")
      const { session } = yield* beginReview("late")
      const store = yield* Store
      yield* store.transaction((tx) => tx.update("session", { id: session }, { model: "model-a" }))
      yield* verdict("late", { verdict: "pass" })
      yield* approves("late")
      const [asked] = yield* news("late")
      expect(asked!.body.facts.note).toContain("model-a")
    }).pipe(Effect.provide(team())))
})

describe("a change at its review limit", () => {
  const cto = Address.make("line-cto/web")
  const general = Address.make("general-cto")
  const withLimit = (realQueue = false) => {
    const project = startingRecords({ lines: ["web", "api"], limits: { open_changes: 3 } })["project.yaml"]!
    const decided = architectureFile("2026-12-20-dates", { state: "decided", items: ["WEB-001"] })
    return layerDuties.pipe(
      Layer.provideMerge(layerAdmission),
      Layer.provideMerge(team({ realQueue, records: { files: { ...someItems, ...decided, "project.yaml": project }, mstackYaml: { danger: ["src/dates.ts"] } } }))
    )
  }
  const disputesTwice = Effect.gen(function*() {
    yield* reviewing({ "src/dates.ts": "const day = 27\n" })
    yield* fails("late")
    yield* directs("late", { text: "A reminder about the date." }, cto)
    yield* write("late", { "src/dates.ts": "const day = 30\n" })
    yield* submitted("late")
    const second = yield* beginReview("late")
    expect(second.round).toBe(2)
    expect(yield* verdict("late", { verdict: "fail", findings: [finding] })).toMatchObject({ verdict: "fail", round: 2, next: cto })
    return { ...second, target: `change-correction/late/2/${second.commit}/${second.id}` }
  })
  const ruling = (target: string) => `${target}\nf1: Keep the 31st without deleting the customer's data.`
  const heldDuties = Effect.gen(function*() {
    return (yield* (yield* Duties).now).filter(({ kind, subject }) => kind === "resolve-review" && subject === "late")
  })
  const heldFor = Effect.fnUntraced(function*(review: Uuid, submission: number) {
    const failed = yield* (yield* Store).row("review", { id: review })
    expect(failed).toMatchObject({ state: "failed", submission })
    if (failed === undefined) throw new Error("Missing failed review")
    const kind = "resolve-review"
    const id = dutyId({ kind, address: cto, subject: "late" })
    const revision = dutyRevision(kind, { submission, held_at: failed.at })
    const holds = yield* heldDuties
    expect(holds).toMatchObject([{ id, kind, address: cto, revision, attempt: 0 }])
    const [hold] = holds
    if (hold === undefined) throw new Error("Missing review hold")
    const duties = yield* Duties
    expect(yield* duties.holds(hold)).toBe(true)
    const message = yield* duties.message(hold)
    expect(message).toMatchObject({
      id: dutyMessageId({ duty: id, revision, given: hold.given, attempt: 0 }),
      kind: "duty", to: cto, subject: "late", body: { text: expect.stringContaining(finding.text) }
    })
    return { hold, message }
  })

  it.effect("keeps the general CTO's ruling from before the only product line had its own CTO", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const late = change("late", null)
      yield* opens(late)
      const facts = readFacts(store, late.name, () => Effect.succeed([]))
      for (const round of [1, 2]) {
        yield* keptSubmission(late.name, round, String(round).repeat(40))
        yield* reviewed(late.name, round, "failed", { findings: [{ ...finding, id: Slug.make(finding.id) }] })
        expect((yield* facts).reviewResolution?.state).toBe(round === 1 ? undefined : "held")
      }
      const failed = yield* store.row("review", { submission: 2 })
      const kept = yield* store.keepText(ruling(`change-correction/late/2/${"2".repeat(40)}/${failed!.id}`))
      yield* pass("1 minute")
      yield* store.transaction((tx) => tx.insert("direction", {
        change: late.name, submission: 2, to: "writer", one_more: true, by: general,
        text_path: kept.path, text_sha256: kept.sha256, at: tx.at
      }))
      expect(yield* ctoOf(late)).toBe(cto)
      expect((yield* facts).reviewResolution?.state).toBe("ruled")
      yield* store.transaction((tx) => tx.update("direction", { change: late.name }, { by: Address.make("line-cto/api") }))
      expect((yield* facts).reviewResolution?.state).toBe("held")
    }).pipe(Effect.provide(facturas({ project: { lines: ["web"], limits: { open_changes: "none", review_rounds: 1 }, roles: { "general-cto": { model: "model-a", effort: "high", pool: "main" } } } }))))

  it.effect("holds writing until its CTO rules, then asks other eyes for the exact correction", () =>
    Effect.gen(function*() {
      const { commit: failed, target } = yield* disputesTwice
      expect(yield* news("late")).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "duty", to: cto, body: { text: expect.stringContaining(target) } })]))
      expect((yield* (yield* Duties).now).some(({ kind, subject }) => kind === "write" && subject === "late")).toBe(false)
      yield* write("late", { "src/dates.ts": "const day = 31\n" })
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
      expect(yield* refusal(directs("late", { text: "Read it again." }, cto))).toBe("nothing-to-direct")
      expect(yield* refusal(directs("late", { text: ruling(`${target}-old`) }, cto))).toBe("nothing-to-direct")
      expect(yield* refusal(directs("late", { text: ruling(target) }, general))).toBe("nothing-to-direct")
      yield* directs("late", { text: ruling(target) }, cto)
      expect(yield* refusal(approves("late"))).toBe("no-review")
      const corrected = yield* submitted("late")
      expect(yield* beginReview("late")).toMatchObject({ commit: corrected.commit, round: 2, scope: "repair" })
      const verified = { row: "f1", ran: "Tried the 31st; it stays the 31st." }
      expect(yield* refusal(verdict("late", { verdict: "pass", answers: [...answers, verified] }, { filled: { commit: failed } }))).toBe("commit-moved")
      expect(yield* unanswered("late", [verified])).toEqual(["harm", "danger"])
      expect(yield* unanswered("late", answers)).toEqual(["f1"])
      yield* verdict("late", { verdict: "pass", answers: [...answers, verified] })
      yield* runChecks(named("late"), "full")
      expect(yield* stageOf("late")).toBe("approving")
    }).pipe(Effect.provide(withLimit())))

  const verified = { row: "f1", ran: "Tried the 31st; it stays the 31st." }
  const confirm = () => verdict("late", { verdict: "pass", answers: [...answers, verified] })
  const full = Effect.fnUntraced(function*(commit: Commit) {
    expect(yield* (yield* Checks).run({ commit, suite: "full", asked_by: "supervisor" })).toMatchObject({ _tag: "Ended", row: { state: "passed" } })
  })
  const conflict = { kind: "merge.conflict", to: "writer/late", body: { files: ["src/dates.ts"], meets: null } }
  const writeDuty = Effect.map(Effect.flatMap(Duties, ({ now }) => now), (all) =>
    all.filter(({ kind, subject }) => kind === "write" && subject === "late").map(({ address }) => address))

  it.effect("returns unfinished exact confirmation to the inbox once after a cut", () =>
    Effect.gen(function*() {
      const { target } = yield* disputesTwice
      yield* directs("late", { text: ruling(target) }, cto)
      yield* write("late", { "src/dates.ts": "const day = 31\n" })
      yield* submitted("late")
      const { id, session } = yield* beginReview("late")
      const store = yield* Store
      const event = yield* store.row("event", { kind: "review.requested", subject: "late" }, { order: ["-seq"] })
      const { message } = Schema.decodeUnknownSync(Schema.Struct({ message: Uuid }))(event?.data)
      const notice = yield* store.row("outbox", { message, address: reviewerOf("late") })
      if (notice === undefined) throw new Error("Missing confirmation request")
      const { address, kind, subject, from_address, reply_to, wakes, body_path, body_sha256 } = notice
      yield* store.transaction((tx) => tx.insert("inbox", {
        message, address, kind, subject, from_address, reply_to, wakes, body_path, body_sha256,
        state: "given", given_to: session, attempts: 0, at: tx.at
      }))

      const restore = () => store.transaction((tx) => putBack(tx, session))
      yield* restore()
      expect(yield* store.row("inbox", { message, address })).toMatchObject({ state: "waiting", given_to: null, attempts: 1 })
      yield* restore()
      expect(yield* store.row("inbox", { message, address })).toMatchObject({ state: "waiting", given_to: null, attempts: 1 })
      expect(yield* store.row("review", { id })).toMatchObject({ state: "running", submission: 3, round: 2, scope: "repair" })
    }).pipe(Effect.provide(withLimit())))

  it.effect.each([false, true])("names the files and returns writing after an approved queue conflict (ruled: %s)", (ruled) =>
    Effect.gen(function*() {
      if (ruled) {
        const { target } = yield* disputesTwice
        yield* directs("late", { text: ruling(target) }, cto)
      } else {
        yield* openChange("late")
      }
      const commit = yield* write("late", { "src/dates.ts": "const day = 31\n" })
      const first = yield* submitted("late")
      expect(first).toMatchObject({ commit, checks: "passed" })
      if (ruled) {
        expect(yield* beginReview("late")).toMatchObject({ round: 2, scope: "repair", commit })
        yield* confirm()
      } else {
        yield* passes("late")
      }
      yield* full(commit)
      expect(yield* approves("late")).toMatchObject({ by: "supervisor", commit })
      yield* news("late")
      const world = yield* Computer
      const base = yield* world.commit({ "src/dates.ts": "const day = 28\n" })
      expect(yield* Stream.runCollect(mergeQueue)).toMatchObject([{ change: "late", result: "conflict" }])
      expect(yield* news("late")).toMatchObject([conflict])
      expect(yield* writeDuty).toEqual([writerOf("late")])
      expect(yield* heldDuties).toEqual([])
      expect(yield* Effect.flip(approves("late"))).toMatchObject({ rule: "given-back" })
      if (!ruled) return

      const folder = (yield* Workspaces).folderOf(writerOf("late"))
      const git = (yield* Processes).run
      expect(yield* git("git", ["-C", folder, "fetch", world.project, base], { cleanEnv: true, env: world.env })).toMatchObject({ exitCode: 0 })
      expect(yield* git("git", ["-C", folder, "merge", "--no-commit", base], { cleanEnv: true, env: world.env })).toMatchObject({ exitCode: 1 })
      const resolved = yield* write("late", { "src/dates.ts": "const day = 31 // reconciled with base\n" })
      expect(yield* submitted("late")).toMatchObject({ number: 4, commit: resolved, checks: "passed" })
      expect(yield* beginReview("late")).toMatchObject({ round: 2, scope: "repair", commit: resolved })
      yield* confirm()
      yield* full(resolved)
      expect(yield* approves("late")).toMatchObject({ by: "supervisor", commit: resolved })
      expect(yield* Stream.runCollect(mergeQueue)).toMatchObject([{ change: "late", result: "merged" }])
      expect(yield* Stream.runCollect(mergeQueue)).toEqual([])
    }).pipe(Effect.provide(withLimit(true))))

  it.effect("keeps the quick-check cause in the writer's brief after replay, then confirms the repaired commit only", () =>
    Effect.gen(function*() {
      const { target } = yield* disputesTwice
      yield* directs("late", { text: ruling(target) }, cto)
      const store = yield* Store
      const writer = writerOf("late")
      const commit = yield* write("late", { "src/dates.ts": "const day = 31\n", broken: "the February fixture cannot be loaded" })
      const requestId = Uuid.make("00000000-0000-4000-8000-000000000087")
      yield* sessionOf(writer)
      const submit = () => handOver("late", {}, writer, { requestId })
      const first = yield* Effect.forkChild(submit())
      yield* store.waitFor(store.row("session", { address: writer, state: "waiting" }))
      yield* Fiber.interrupt(first)
      expect(yield* runChecks(named("late"), "quick")).toBe("failed")
      expect(yield* submit()).toMatchObject({ number: 3, commit, checks: "later" })
      expect(yield* store.rows("submission", { change: named("late") })).toHaveLength(3)
      const failed = yield* store.rows("check_result", { suite: "quick", state: "failed" }, { order: ["attempt"] })
      expect(failed).toHaveLength(2)
      const log = failed[1]?.log_path
      if (log == null) throw new Error("The second failed check should have a log")
      const project = (yield* (yield* Records).get("project")).value.header
      const { text, turn } = yield* (yield* Guidance).brief(writer, expectedOf(project, "writer"))
      const brief = `${text}\n${turn}`
      expect(brief).toContain(commit.slice(0, 8))
      expect(brief).toContain("the quick checks fail: the February fixture cannot be loaded")
      expect(brief).toContain(log.split("/").at(-1))
      expect(yield* writeDuty).toEqual([writer])
      expect(yield* heldDuties).toEqual([])
      expect(yield* store.rows("review", { subject_kind: "change", subject: Slug.make("late") })).toHaveLength(2)

      const current = (yield* (yield* Duties).now).find(({ kind, subject }) => kind === "write" && subject === "late")
      if (current === undefined) throw new Error("Missing writer's quick-check repair duty")
      const { id: duty, revision } = current
      const old = Sha256.make("0".repeat(64))
      const passedUp = { duty, given: 0, attempt: 3, waits_for: null, waits_since: null }
      yield* store.transaction((tx) => Effect.gen(function*() {
        yield* tx.insert("duty_state", { ...passedUp, revision: old, since: tx.at, passed_to: cto })
        yield* tx.insert("duty_state", { ...passedUp, revision, since: tx.at, passed_to: general })
      }))
      const again = (asked: { readonly requestId?: Uuid } = {}) => as(cto, direct, {
        change: "late", text: "Repair the February fixture and hand over the checked commit."
      }, asked)
      expect(yield* refusal(again())).toBe("nothing-to-direct")
      expect(yield* store.row("duty_state", { duty, revision })).toMatchObject({ given: 0, passed_to: general })
      yield* store.transaction((tx) => tx.update("duty_state", { duty, revision }, { passed_to: cto }))
      yield* pass("1 minute")
      const request = { requestId: Uuid.make("00000000-0000-4000-8000-000000000088") }
      expect(yield* again(request)).toEqual({ change: "late", to: "writer", stage: "writing" })
      expect(yield* again(request)).toEqual({ change: "late", to: "writer", stage: "writing" })
      expect(yield* refusal(again())).toBe("nothing-to-direct")
      expect(yield* store.row("duty_state", { duty, revision })).toMatchObject({ given: 1, attempt: 0, passed_to: null })
      expect(yield* store.row("duty_state", { duty, revision: old })).toMatchObject({ given: 0, attempt: 3, passed_to: cto })
      expect((yield* (yield* Duties).now).find(({ id }) => id === duty)).toMatchObject({ revision, given: 1, passed_to: null })
      expect(yield* store.rows("direction", { change: named("late"), submission: 3 })).toMatchObject([{ to: "writer", by: cto, one_more: false }])

      const repaired = yield* write("late", { broken: null, "src/dates.ts": "const day = 31 // checked February\n" })
      expect(yield* submitted("late")).toMatchObject({ number: 4, commit: repaired, checks: "passed" })
      expect(yield* beginReview("late")).toMatchObject({ round: 2, scope: "repair", commit: repaired })
      expect(yield* refusal(verdict("late", { verdict: "pass", answers: [...answers, verified] }, { filled: { commit } }))).toBe("commit-moved")
      yield* confirm()
      expect(yield* runChecks(named("late"), "full")).toBe("passed")
      expect(yield* approves("late")).toMatchObject({ by: "supervisor", commit: repaired })
      expect(yield* store.row("approval", { change: named("late"), commit })).toBeUndefined()
    }).pipe(Effect.provide(withLimit())))

  it.effect("keeps the CTO hold when the text that binds a ruling is lost", () =>
    Effect.gen(function*() {
      const { target } = yield* disputesTwice
      yield* directs("late", { text: ruling(target) }, cto)
      const store = yield* Store
      yield* store.transaction((tx) => tx.update("direction", { change: named("late"), one_more: true }, { text_path: "missing-ruling.txt" }))
      expect(yield* heldDuties).toMatchObject([{ address: cto }])
      expect(yield* writeDuty).toEqual([])
      yield* write("late", { "src/dates.ts": "const day = 31\n" })
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
      expect(yield* refusal(directs("late", { text: ruling(target) }, cto))).toBe("nothing-to-direct")
    }).pipe(Effect.provide(withLimit())))

  it.effect.each([false, true])("keeps an approved correction with lost evidence out of the base unless already moved (moved: %s)", (moved) =>
    Effect.gen(function*() {
      const { target } = yield* disputesTwice
      yield* directs("late", { text: ruling(target) }, cto)
      yield* write("late", { "src/dates.ts": "const day = 31\n" })
      const { commit } = yield* submitted("late")
      yield* beginReview("late")
      yield* confirm()
      yield* full(commit)
      expect(yield* approves("late")).toMatchObject({ by: "supervisor" })
      const store = yield* Store
      const tree = yield* Tree
      const base = yield* tree.base
      const stopped = new Error("the queue was cut")
      const cut = Tree.of({ ...tree, publish: (from, to, guard) =>
        Effect.andThen(moved ? tree.publish(from, to, guard) : Effect.void, Effect.die(stopped)) })
      const end = yield* Effect.exit(Stream.runCollect(mergeQueue).pipe(Effect.provideService(Tree, cut)))
      if (Exit.isSuccess(end)) throw new Error("Expected the queue to stop at publish")
      expect(Cause.squash(end.cause)).toBe(stopped)
      const intent = yield* store.row("intent", { kind: "publish", done_at: null })
      if (intent === undefined) throw new Error("The cut should leave a publish intent")
      const baseAtCut = yield* tree.base
      expect(baseAtCut === base).toBe(!moved)
      yield* store.transaction((tx) => tx.update("direction", { change: named("late"), one_more: true }, { text_path: "missing-ruling.txt" }))
      if (moved) {
        expect(yield* recoverPublish(intent)).toMatchObject({ _tag: "Merged", results: [{ change: "late", result: "merged" }] })
        expect(yield* store.row("intent", { id: intent.id, done_at: null })).toBeUndefined()
      } else {
        expect(yield* stageOf("late")).toBe("writing")
        expect(yield* heldDuties).toMatchObject([{ address: cto }])
        expect(yield* Effect.flip(recoverPublish(intent))).toMatchObject({ rule: "commit-moved", says: "late is held after review" })
      }
      expect(yield* tree.base).toBe(baseAtCut)
    }).pipe(Effect.provide(withLimit(true))))

  it.effect("does not release a second correction after independent confirmation fails", () =>
    Effect.gen(function*() {
      const { id: review, target } = yield* disputesTwice
      const { hold: first, message } = yield* heldFor(review, 2)
      expect(message.body).toMatchObject({ text: expect.stringContaining(`\`${target}\``) })
      yield* directs("late", { text: ruling(target) }, cto)
      expect(yield* heldDuties).toEqual([])
      expect(yield* (yield* Duties).holds(first)).toBe(false)
      yield* write("late", { "src/dates.ts": "const day = 29\n" })
      yield* submitted("late")
      const { commit, id } = yield* beginReview("late")
      expect(yield* verdict("late", { verdict: "fail", findings: [finding] })).toMatchObject({ round: 2, next: cto })
      const { hold: second, message: retry } = yield* heldFor(id, 3)
      expect(second.id).toBe(first.id)
      expect(second.revision).not.toBe(first.revision)
      expect(retry).toMatchObject({ kind: "duty", to: cto, body: { text: expect.stringContaining("A correction cannot be released here.") } })
      expect(yield* refusal(approves("late"))).toBe("no-review")
      expect(yield* refusal(directs("late", { text: ruling(`change-correction/late/3/${commit}/${id}`) }, cto))).toBe("nothing-to-direct")
      yield* write("late", { "src/dates.ts": "const day = 31\n" })
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
    }).pipe(Effect.provide(withLimit())))

  it.effect("returns the first failure to the writer and refuses a merge", () =>
    Effect.gen(function*() {
      yield* reviewing()
      expect(yield* fails("late")).toMatchObject({ round: 1, next: writerOf("late") })
      const duties = (yield* (yield* Duties).now).filter(({ subject }) => subject === "late")
      expect(duties.map(({ kind }) => kind)).toEqual(["write"])
      expect(yield* refusal(approves("late"))).toBe("no-review")
    }).pipe(Effect.provide(withLimit())))
})

describe("the questions of a review", () => {
  const project = startingRecords({ level: "experiment" })["project.yaml"]!
  it.effect.each([undefined, "Low", "Medium", "High"])("an experiment with request risk %s", (risk) =>
    Effect.gen(function*() {
      const late = change("late", "WEB-001")
      yield* opens(late)
      const facts = yield* readFacts(yield* Store, late.name, () => Effect.succeed([]))
      expect(facts.highRisk).toBe(risk === "High")
      expect(needsFull(facts)).toBe(risk === "High")
    }).pipe(Effect.provide(facturas({ project: { level: "experiment" }, records: forRequest(risk) }))))

  const high = "at\tactor\tsubject\tdecision\twhy\tevidence\n" +
    `2026-12-20T10:00:00Z\tgeneral-cto\t${request}\tDates\t\trisk=High\n`
  const lowered = high + `2026-12-20T11:00:00Z\tgeneral-cto\t${request}\tDates\t\trisk=Low\n`

  /** Build guidance again so it sees the real stages instead of the ones supplied by facturas. */
  const experiment = (field: string | undefined, log: string) => Layer.fresh(layerGuidance).pipe(
    Layer.provideMerge(layerStages),
    Layer.provideMerge(Layer.mock(Tree)({ base: Effect.succeed(base) })),
    Layer.provideMerge(facturas({
      project: { level: "experiment" },
      records: { ...forRequest(field), ...changeFile("late", { item: "WEB-001" }), "decision-log.tsv": log },
      git: Layer.mock(Git)({
        resolve: () => Effect.succeed(base),
        readFile: () => Effect.succeed(undefined),
        listFiles: () => Effect.succeed([]),
        mergeBase: () => Effect.succeed(base),
        changedFiles: () => Effect.succeed([{ status: "M", path: "src/dates.txt" }]),
        diff: () => Effect.succeed("")
      })
    }))
  )

  it.effect.each([
    { source: "the field alone", field: "High", log: "broken\n", risk: "High" },
    { source: "the log alone", field: undefined, log: high, risk: "High" },
    { source: "the newest classification", field: undefined, log: lowered, risk: "Low" },
    { source: "the field over the log", field: "Low", log: high, risk: "Low" }
  ])("checks and reviews an experiment using $source", ({ field, log, risk }) =>
    Effect.gen(function*() {
      const late = change("late", "WEB-001")
      yield* opens(late)
      const quick = TreeKey.make("2".repeat(64))
      yield* keptSubmission("late", 1, "1".repeat(40), "Dates", { quick })
      yield* (yield* Store).transaction((tx) => tx.insert("check_result", {
        tree_key: quick, suite: "quick", attempt: 1, asked_by: Slug.make("supervisor"), state: "passed",
        started_at: tx.at, ended_at: tx.at, exit_code: 0, log_path: "quick.log", seconds: 0
      }))

      const records = yield* Records
      expect(yield* requestRisk(yield* records.get("request", request))).toBe(risk)
      const now = yield* (yield* Stages).of(late.name)
      const danger = risk === "High"
      expect(now.facts.highRisk).toBe(danger)
      expect(now.facts.level).toBe(danger ? "pilot" : "experiment")
      expect(needsFull(now.facts)).toBe(danger)

      const { session, commit } = yield* beginReview("late")
      const member = {
        change: late.name, item: late.item, line: late.line, writer: late.writer,
        submission: 1, reviewed: commit, link: commit, rounds: 1, approved_by: cto
      }
      const suite = yield* suiteOf(yield* whereNow, yield* records.mstackYaml(), {
        changes: [now], publishing: { batch: BatchId.make("b-0001"), from: late.opened_base, to: commit, members: [member] }
      })
      expect(suite).toBe(danger ? "full" : "quick")

      expect(yield* (yield* Guidance).danger(late.name)).toBe(danger)
      expect((yield* valuesOf("reviewer/late"))["review.danger"]).toBe(danger ? "yes" : undefined)
      const caller = { address: reviewerOf("late"), session, change: late.name }
      const withoutAnswers = giveVerdict({ verdict: "pass", commit, answers: [] }, caller, {
        caller: { _tag: "Role", role: "reviewer", ...caller }, requestId: uuid(10)
      })
      if (danger) {
        const refused = yield* Effect.flip(withoutAnswers)
        expect(refused).toMatchObject({ rule: "review-answers" })
        expect(refused.message).toContain("the question `harm`")
        expect(refused.message).toContain("the question `danger`")
      } else {
        expect(yield* withoutAnswers).toMatchObject({ verdict: "pass" })
      }
    }).pipe(Effect.provide(experiment(field, log))))

  it.effect("ask an experiment too about a folder that mstack.yaml names", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* beginReview("late")
      expect(yield* verdict("late", { verdict: "pass", answers: [] })).toMatchObject({ verdict: "pass" })
      yield* openChange("money", { item: "WEB-002" })
      yield* write("money", { "src/money/list.txt": "1\n" })
      yield* submitted("money")
      yield* beginReview("money")
      expect(yield* unanswered("money", [])).toEqual(["harm", "danger"])
    }).pipe(Effect.provide(team({ records: { files: { ...someItems, "project.yaml": project }, mstackYaml: { danger: ["src/money/"] } } }))))

  it.effect("after a pass are of the difference with what passed", () =>
    Effect.gen(function*() {
      yield* reviewing({ "src/dates.ts": "const day = 31\n" })
      yield* beginReview("late")
      expect(yield* unanswered("late", [])).toEqual(["harm", "danger"])
      yield* verdict("late", { verdict: "pass" })
      yield* runChecks(named("late"), "full")
      yield* directs("late")
      yield* write("late", good)
      yield* submitted("late")
      expect(yield* beginReview("late")).toMatchObject({ scope: "difference" })
      expect(yield* verdict("late", { verdict: "pass", answers: [] })).toMatchObject({ verdict: "pass" })
    }).pipe(Effect.provide(team({ records: { files: someItems, mstackYaml: { danger: ["src/dates.ts"] } } }))))
})

describe("a verdict that is too long for the board", () => {
  const web = Address.make("line-cto/web")
  const many = (from: number) =>
    Array.from({ length: 60 }, (_, at) => ({ id: `f${from + at}`, text: `src/dates.txt:${at}, in the parser: the case of the 31st, with an hour, gives the 30th, as it was before it all, and not the 31st, with the hour that it had` }))

  it.effect("is kept whole, and each one is told what fits and where the rest is", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const findings = many(1)
      expect(yield* fails("late", findings)).toMatchObject({ verdict: "fail", next: "writer/late" })
      const [failed] = yield* news("late")
      const store = yield* Store
      const [first] = yield* store.rows("review", { subject: Slug.make("late") })
      if (first?.text_path == null || failed === undefined) throw new Error("The first verdict or its notice is missing")
      expect(failed).toMatchObject({ kind: "review.failed", to: "writer/late" })
      expect(failed.body.findings.at(-1).text).toContain(first.text_path)

      // The writer answers all of them, and that is long too
      yield* write("late", { "src/dates.txt": "two\n" })
      yield* submitted("late", { text: "It keeps the 31st. ".repeat(900) })
      expect((yield* news("late")).map(({ kind }) => kind)).toEqual(["review.requested"])

      const second = yield* beginReview("late")
      const short = { ...finding, id: "g1" }
      expect(yield* verdict("late", { verdict: "fail", findings: [short] })).toMatchObject({ verdict: "fail", round: 2, next: web })
      const messages = yield* news("late")
      expect(messages).toMatchObject([{ kind: "duty", to: web }])
      const text: unknown = messages[0]?.body.text
      if (typeof text !== "string") throw new Error("The CTO duty has no text")
      expect(text).toContain(`\`change-correction/late/2/${second.commit}/${second.id}\``)
      expect(text.split("\n")).toContain(`- ${short.id}: ${short.text}`)
      const longReview = yield* store.row("review", { id: first.id })
      const shortReview = yield* store.row("review", { id: second.id })
      if (longReview === undefined || shortReview === undefined) throw new Error("Both verdicts must remain available")
      expect((yield* verdictText(longReview)).findings).toEqual(findings)
      expect((yield* verdictText(shortReview)).findings).toEqual([short])

      expect(yield* refusal(directs("late", { text: "Quick reminder: keep the 31st." }, web))).toBe("nothing-to-direct")
      yield* write("late", { "src/dates.txt": "three\n" })
      expect(yield* refusal(handOver("late"))).toBe("no-new-commit")
    }).pipe(Effect.provide(team())))
})

describe("what moved while a program read", () => {
  /** Something that another process does after the facts were read, and before the transaction. */
  const meanwhile = Effect.fnUntraced(function*(does: Effect.Effect<unknown, unknown>) {
    const store = yield* Store
    return { ...store, keepText: (text: string) => Effect.andThen(Effect.orDie(does), store.keepText(text)) }
  })
  const anotherSubmission = Effect.gen(function*() {
    const store = yield* Store
    const last = (yield* store.row("submission", { change: named("late") }))!
    return store.transaction((tx) => tx.insert("submission", { ...last, number: last.number + 1 }))
  })

  it.effect("a verdict is not kept for a submission that is no longer the last one", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const { id } = yield* beginReview("late")
      const store = yield* meanwhile(yield* anotherSubmission)
      expect(yield* refusal(verdict("late", { verdict: "pass" }).pipe(Effect.provideService(Store, store)))).toBe("commit-moved")
      expect((yield* store.row("review", { id }))?.state).toBe("running")
    }).pipe(Effect.provide(team())))

  it.effect("nor is one of a review that was stopped", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const { id } = yield* beginReview("late")
      const real = yield* Store
      const store = yield* meanwhile(real.transaction((tx) => tx.update("review", { id }, { state: "stopped" })))
      expect(yield* refusal(verdict("late", { verdict: "pass" }).pipe(Effect.provideService(Store, store)))).toBe("not-your-review")
      expect((yield* store.row("review", { id }))?.state).toBe("stopped")
    }).pipe(Effect.provide(team())))

  it.effect("a direction that crosses the entry into the queue takes the change out of it", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* passes("late")
      yield* runChecks(named("late"), "full")
      const store = yield* meanwhile(yield* Effect.map(Effect.context<any>(), (context) => approves("late").pipe(Effect.provide(context)) as Effect.Effect<unknown, unknown>))
      expect(yield* directs("late").pipe(Effect.provideService(Store, store))).toMatchObject({ to: "writer" })
      expect((yield* store.rows("direction")).map(({ change }) => change)).toEqual(["late"])
      expect(yield* store.rows("approval", { change: named("late") })).toEqual([])
      expect((yield* (yield* Stages).of(named("late"))).stage).toBe("writing")
    }).pipe(Effect.provide(team())))
})

describe("a change of the documenter", () => {
  const project = startingRecords({ lines: ["web", "api"] })["project.yaml"]!

  it.effect("is of the general CTO, also with several lines", () =>
    Effect.gen(function*() {
      const documenter = Address.make("documenter")
      yield* as(documenter, open, { name: "pages", kind: "document", goal: "docs/use.md is right", left_out: "The rest", proof: "Following it works" })
      yield* write("pages", { "docs/use.md": "Now\n" }, documenter)
      yield* submitted("pages", {}, documenter)
      expect((yield* news("pages")).map(({ copy_to }) => copy_to)).toEqual(["general-cto"])
      yield* passes("pages")
      yield* runChecks(named("pages"), "full")
      yield* approves("pages")
      expect(kindsOf(yield* news("pages"))).toEqual(["happened to general-cto"])
      const { ctoOf, of } = yield* Stages
      const { change } = (yield* of(named("pages"))).facts
      expect(yield* ctoOf(change)).toBe("general-cto")
      expect(yield* ctoOf({ ...change, writer: writerOf("pages") })).toBe("line-cto/web")
      expect((yield* (yield* Stages).of(named("pages"))).owes).toBeNull()
      expect(yield* refusal(directs("pages", {}, Address.make("line-cto/web")))).toBe("not-your-line")
      expect(yield* directs("pages")).toMatchObject({ to: "writer" })
    }).pipe(Effect.provide(team({ records: { files: { ...someItems, "project.yaml": project } } }))))
})

describe("direct refuses", () => {
  it.effect("a missing change and invalid text, but takes a queued change back", () =>
    Effect.gen(function*() {
      expect(yield* refusal(directs("nobody"))).toBe("no-such-change")
      yield* openChange("late")
      expect(yield* directs("late")).toMatchObject({ to: "writer", stage: "writing" })
      yield* write("late", good)
      yield* submitted("late")
      const { id } = yield* beginReview("late")
      expect(yield* refusal(directs("late", { text: "  " }))).toBe("empty-text")
      expect(yield* refusal(directs("late", { text: `ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
      expect(yield* directs("late")).toMatchObject({ to: "writer", stage: "writing" })
      expect(yield* (yield* Store).row("review", { id })).toMatchObject({ state: "stopped" })
      yield* write("late", { "src/dates.txt": "two\n" })
      yield* submitted("late")
      yield* passes("late")
      yield* runChecks(named("late"), "full")
      yield* approves("late")
      expect(yield* stageOf("late")).toBe("queued")
      expect(yield* directs("late")).toMatchObject({ to: "writer", stage: "writing" })
      expect(yield* (yield* Store).rows("approval")).toEqual([])
      expect(yield* refusal(approves("late"))).toBe("given-back")
      yield* write("late", { "src/dates.txt": "three\n" })
      yield* submitted("late")
      yield* runChecks(named("late"), "full")
      expect(yield* refusal(approves("late"))).toBe("commit-moved")
      expect(yield* stageOf("late")).toBe("reviewing")
    }).pipe(Effect.provide(team())))

  it.effect("another line", () =>
    Effect.gen(function*() {
      const files = { ...someItems, ...itemFile({ id: "API-001", line: "api" }), "project.yaml": startingRecords({ lines: ["web", "api"] })["project.yaml"]! }
      yield* Effect.gen(function*() {
        yield* openChange("late", { item: "API-001" })
        yield* write("late", good)
        yield* submitted("late")
        yield* passes("late")
        yield* runChecks(named("late"), "full")
        expect(yield* refusal(directs("late", {}, Address.make("line-cto/web")))).toBe("not-your-line")
        expect(yield* directs("late", {}, Address.make("line-cto/api"))).toMatchObject({ stage: "writing" })
      }).pipe(Effect.provide(team({ records: { files } })))
    }))
})

describe("direct gives again a duty that passed up", () => {
  const passUp = Effect.fnUntraced(function*(kind: "write" | "review") {
    const address = kind === "write" ? writerOf("late") : reviewerOf("late")
    const duty = dutyId({ kind, subject: "late", address })
    const { revision } = (yield* (yield* Duties).now).find(({ id }) => id === duty)!
    const row = { duty, revision, since: Time.make("2026-12-23T12:00:00.000Z"), given: 0, attempt: 3, waits_for: null, waits_since: null, passed_to: Address.make("general-cto") }
    yield* (yield* Store).transaction((tx) => tx.insert("duty_state", row))
    return duty
  })

  it.effect("in `writing`, to the writer", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* news("late")
      const duty = yield* passUp("write")
      expect(yield* directs("late")).toEqual({ change: "late", to: "writer", stage: "writing" })
      expect(yield* news("late")).toMatchObject([{ kind: "change.directed", to: "writer/late", body: { text: "Do it in the parser" } }])
      expect(yield* (yield* Store).row("duty_state", { duty })).toMatchObject({ given: 1, attempt: 0, passed_to: null })
      expect((yield* (yield* Stages).of(named("late"))).facts.directions).toMatchObject([{ submission: null, to: "writer" }])
    }).pipe(Effect.provide(team())))

  it.effect("in the same transaction as the direction, so a cut leaves both or none", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      const duty = yield* passUp("write")
      const store = yield* Store
      let made = 0
      const cutAfterOne: typeof store = {
        ...store,
        transaction: (body) => Effect.suspend(() => (made += 1) > 1 ? Effect.die("the process ended") : store.transaction(body))
      }
      yield* Effect.exit(directs("late").pipe(Effect.provideService(Store, cutAfterOne)))
      expect(yield* store.rows("direction")).toHaveLength(1)
      expect(yield* store.row("duty_state", { duty })).toMatchObject({ given: 1, passed_to: null })
    }).pipe(Effect.provide(team())))

  it.effect("and only what it says when it passed up before the last submission, because the writer is on it now", () =>
    Effect.gen(function*() {
      yield* openChange("late")
      yield* passUp("write")
      yield* write("late", good)
      yield* submitted("late")
      yield* fails("late")
      expect(yield* directs("late")).toMatchObject({ to: "writer" })
      expect(yield* (yield* Store).rows("duty_state", { given: 1 })).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("in `reviewing`, to another session, for the same submission", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const { commit, id } = yield* beginReview("late")
      yield* passUp("review")
      expect(yield* directs("late")).toEqual({ change: "late", to: "reviewer", stage: "reviewing" })
      expect(yield* (yield* Store).row("review", { id })).toMatchObject({ state: "stopped" })
      const all = yield* news("late")
      expect(kindsOf(all)).toEqual(["review.requested to reviewer/late"])
      expect(all[0]!.body).toMatchObject({ commit, round: 1, directed: "Do it in the parser" })
      // The one that was stopped is not a round
      expect(yield* passes("late")).toMatchObject({ round: 1 })
    }).pipe(Effect.provide(team())))
})

describe("`send --reply-to` gives again a review that passed up to the owner's chat", () => {
  const controller: Caller = { _tag: "Controller", tool: "claude", chat: "mine" }
  const escalate = Effect.gen(function*() {
    const duty = dutyId({ kind: "review", subject: "late", address: reviewerOf("late") })
    const { revision, given } = (yield* (yield* Duties).now).find(({ id }) => id === duty)!
    const store = yield* Store
    const attempt = 6
    const message = yield* store.transaction((tx) =>
      Effect.andThen(
        tx.insert("duty_state", { duty, revision, since: Time.make("2026-12-23T12:00:00.000Z"), given, attempt, waits_for: "cto", waits_since: Time.make("2026-12-23T12:00:00.000Z"), passed_to: Address.make("controller") }),
        tx.send({ kind: "duty.escalated", id: dutyMessageId({ duty, revision, given, attempt }), from: "supervisor", to: Address.make("controller"), subject: "late", change: named("late"), body: { owed: "revisarlo", by: Address.make("general-cto"), attempts: ["nada"], again: "mstack send reviewer/late" } })
      ))
    yield* news("late")
    return { duty, message }
  })
  const replies = (reply_to: string, text = "Abre la pantalla") =>
    Effect.andThen(pass("1 minute"), call(send, controller, { address: reviewerOf("late"), reply_to, text }))

  it.effect("to another session, as `direct` does, and what was said goes in it as `directed`", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const { commit, id } = yield* beginReview("late")
      const { duty, message } = yield* escalate
      const said = yield* replies(message)
      const store = yield* Store
      expect(yield* store.row("review", { id })).toMatchObject({ state: "stopped" })
      expect(yield* store.rows("direction")).toMatchObject([{ change: "late", to: "reviewer", by: "controller", submission: 1 }])
      expect(yield* store.row("duty_state", { duty })).toMatchObject({ given: 1, attempt: 0, passed_to: null })
      // The words travel once, and the id is of the message that has them
      expect(yield* store.row("outbox", { message: said.id })).toMatchObject({ kind: "review.requested", address: "reviewer/late" })
      const all = yield* news("late")
      expect(kindsOf(all)).toEqual(["review.requested to reviewer/late"])
      expect(all[0]!.body).toMatchObject({ commit, round: 1, directed: "Abre la pantalla" })
      expect(yield* refusal(replies(message))).toBe("no-such-message")
      expect(yield* passes("late")).toMatchObject({ round: 1 })
    }).pipe(Effect.provide(team())))

  it.effect("and not when what passed up was of a submission before, because another reviewer is on it now", () =>
    Effect.gen(function*() {
      yield* reviewing()
      yield* beginReview("late")
      const { message } = yield* escalate
      yield* fails("late")
      yield* write("late", { "src/dates.txt": "two\n" })
      yield* submitted("late")
      const { id } = yield* beginReview("late")
      expect(yield* refusal(replies(message))).toBe("no-such-message")
      expect(yield* (yield* Store).row("review", { id })).toMatchObject({ state: "running" })
      expect(yield* (yield* Store).rows("direction")).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("rejects an older escalation while a later attempt of the same review is passed up", () =>
    Effect.gen(function*() {
      yield* reviewing()
      const first = yield* escalate
      yield* replies(first.message)
      const { id, commit } = yield* beginReview("late")
      const next = yield* escalate
      expect(yield* refusal(replies(first.message))).toBe("no-such-message")
      const store = yield* Store
      expect(yield* store.row("review", { id })).toMatchObject({ state: "running" })
      yield* replies(next.message, "Try the 31st")
      expect(yield* store.row("review", { id })).toMatchObject({ state: "stopped" })
      expect(yield* news("late")).toMatchObject([{ kind: "review.requested", body: { commit, round: 1, directed: "Try the 31st" } }])
    }).pipe(Effect.provide(team())))
})
