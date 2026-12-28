import { Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import type { DutyFacts, DutyKind } from "./index.ts"
import {
  Address,
  BatchId,
  changeChannel,
  ChangeName,
  checkPriority,
  Commit,
  Day,
  DutyId,
  dutyId,
  dutyKindNames,
  dutyKinds,
  dutyMessageId,
  dutyPriority,
  dutyRevision,
  EventKind,
  eventData,
  exitCodeOf,
  ItemId,
  longestBody,
  mayTravel,
  messageKindNames,
  messageKinds,
  Misused,
  parseAddress,
  parseDutyId,
  printAddress,
  printBodyFile,
  printMessageBody,
  readBodyFile,
  readMessageBody,
  refuseMessageText,
  Refused,
  roleOf,
  sentBack,
  Sha256,
  sha256,
  Slug,
  Stage,
  stageOwner,
  SupervisorDuty,
  Time,
  TimedOut,
  TreeKey,
  Unavailable,
  Uuid,
  uuidV5,
  WaitsFor
} from "./index.ts"

const uuid = Uuid.make("7f1c0000-0000-4000-8000-000000000000")

describe("addresses", () => {
  it.each([
    ["controller", "controller"],
    ["general-cto", "general-cto"],
    ["line-cto/web", "line-cto"],
    ["writer/invoice-dates", "writer"],
    ["reviewer/invoice-dates", "reviewer"],
    ["reviewer/architecture", "reviewer"],
    ["reviewer/architecture/2026-12-23-tax", "reviewer"],
    ["researcher/2026-12-23-pdf", "researcher"],
    ["architect/2026-12-23-tax", "architect"],
    ["documenter", "documenter"],
    ["operator/billing", "operator"]
  ])("%s is of the %s", (text, role) => {
    const address = Address.make(text)
    expect(printAddress(parseAddress(address))).toBe(text)
    expect(roleOf(address)).toBe(role)
  })

  it.each(["", "writer", "writer/", "writer/A", "writer/a/b", "line-cto", "owner", "supervisor", "controller/x", "architect/tax", "writer/../x", "writer/a b"])("%j is not one", (text) => {
    expect(Schema.is(Address)(text)).toBe(false)
  })
})

describe("ids", () => {
  it("a day and a time are of the calendar", () => {
    expect(Schema.is(Day)("2027-02-29")).toBe(false)
    expect(Schema.is(Day)("2028-02-29")).toBe(true)
    expect(Schema.is(Time)(new Date(0).toISOString())).toBe(true)
    expect(Schema.is(Time)("2026-12-23T10:00:00-03:00")).toBe(false)
  })

  it("a batch has four digits at least", () => {
    expect(["b-0192", "b-10000", "b-192", "b-"].map((id) => Schema.is(BatchId)(id))).toEqual([true, true, false, false])
  })

  it("UUID v5 as the standard gives it", () => {
    expect(uuidV5(Uuid.make("6ba7b810-9dad-11d1-80b4-00c04fd430c8"), "www.example.com")).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2")
  })
})

describe("exit codes", () => {
  it("one for each failure", () => {
    const failures = [
      new Refused({ rule: "a", says: "b", satisfy: "c" }),
      new Misused({ says: "b" }),
      new Unavailable({ needs: "git", says: "b" }),
      new TimedOut({ says: "b" })
    ]
    expect(failures.map(exitCodeOf)).toEqual([1, 2, 3, 4])
    expect(failures[0]?.message).toBe("a: b. c")
  })
})

describe("messages", () => {
  it("retain the message kinds stored in the inbox and outbox", () => {
    expect(messageKindNames).toEqual([
      "change.assigned", "change.amended", "checks.passed", "checks.failed", "review.requested", "review.failed",
      "change.directed", "research.asked", "research.answered",
      "merge.conflict", "merge.failed", "change.merged", "change.abandoned",
      "request.confirmed", "request.done", "request.returned", "decision.asked", "decision.answered", "notice",
      "flag", "trigger.near", "credential.due", "deploy.finished", "deploy.failed", "leak.detected",
      "provider.notice", "spend.over", "restore.due", "goal.changed", "duty", "duty.escalated",
      "product.asked", "product.replied", "product.answered", "product.closed", "question", "reply", "stop", "happened", "pending"
    ])
  })

  it("send a copy only for these kinds", () => {
    expect(messageKindNames.filter((name) => messageKinds[name].copy).toSorted()).toEqual([
      "change.assigned", "decision.answered", "deploy.failed", "leak.detected", "merge.conflict",
      "merge.failed", "review.failed", "review.requested", "spend.over"
    ])
  })

  it("go only from who may send them to who may get them", () => {
    const [cto, writer, controller, reviewer] = ["line-cto/web", "writer/a", "controller", "reviewer/a"].map((text) => Address.make(text)) as [Address, Address, Address, Address]
    expect(mayTravel("change.directed", cto, writer)).toBe(true)
    expect(mayTravel("change.directed", writer, cto)).toBe(false)
    // A CTO or the documenter that writes a change itself is sent back like a writer.
    expect(mayTravel("change.directed", Address.make("general-cto"), cto)).toBe(true)
    expect(mayTravel("change.directed", cto, Address.make("documenter"))).toBe(true)
    expect(mayTravel("change.abandoned", Address.make("general-cto"), cto)).toBe(true)
    expect(mayTravel("review.requested", writer, reviewer)).toBe(true)
    expect(mayTravel("review.requested", "supervisor", reviewer)).toBe(false)
    expect(mayTravel("stop", controller, writer)).toBe(true)
    expect(mayTravel("stop", writer, reviewer)).toBe(false)
  })

  it("wake according to the message body and recipient", () => {
    const to = (text: string) => Address.make(text)
    const merged = (ready: ReadonlyArray<ItemId>) => messageKinds["change.merged"].wakes({ commit: "1a2b3c4d" as never, ready, overlaps: [] }, to("line-cto/web"))
    expect(merged([])).toBe("no")
    expect(merged([ItemId.make("WEB-014")])).toBe("yes")
    const notice = (kind: "milestone" | "stopped" | "spending" | "notice") => messageKinds.notice.wakes({ notice: "2026-12-23-x" as never, kind }, to("controller"))
    expect((["milestone", "stopped", "spending", "notice"] as const).map(notice)).toEqual(["yes", "yes", "yes", "no"])
    expect(messageKinds.stop.wakes({ text: "x" }, to("writer/a"))).toBe("enters")
    const abandoned = ["writer/a", "documenter", "reviewer/a", "general-cto", "line-cto/web"].map((text) => messageKinds["change.abandoned"].wakes({ text: "x" }, to(text)))
    expect(abandoned).toEqual(["stops", "stops", "stops", "yes", "yes"])
  })

  it("carry the words of the owner with nothing lost", () => {
    const words = 'Sí, la A, hasta $1500 "por mes".\n  - y nada más: # esto\n'
    const text = Result.getOrThrow(printMessageBody("decision.answered", { option: "A", words }))
    expect(Result.getOrThrow(readMessageBody("decision.answered", text))).toEqual({ option: "A", words })
    expect(Result.getOrThrow(printMessageBody("question", { text: words }))).toBe(words)
    expect(Result.getOrThrow(readMessageBody("question", words))).toEqual({ text: words })
  })

  it("carry what the CTO said with a review given again", () => {
    for (const [kind, body] of [
      ["review.requested", { commit: "1a2b3c4d", round: 2, report: "It works", directed: "Look at the empty bill" }]
    ] as const) {
      const text = Result.getOrThrow(printMessageBody(kind, body as never))
      expect(Result.getOrThrow(readMessageBody(kind, text))).toMatchObject(body)
    }
  })

  it("refuse a body that is not of their kind", () => {
    const refused = readMessageBody("review.requested", "commit: 1a2b3c4d\n")
    expect(Result.isFailure(refused) && refused.failure.rule).toBe("message-schema")
  })

  it("reads the research and product fields of messages in flight from 2.0.3", () => {
    const ask = "2026-12-23-dates"
    for (const [kind, body] of [
      ["research.asked", { question: "Which day?", known: "UTC", decides: "The date", enough: "One example" }],
      ["research.answered", { answers: [
        { research: ask, question: "Which day?", answer: "Monday" },
        { research: "2026-12-23-times", question: "When?", answer: "Midnight" }
      ] }],
      ["product.asked", { for: "sheet", what: "Dates", round: 3, request: ask }],
      ["product.replied", { words: "At midnight", round: 3 }],
      ["product.answered", { ask, round: 4 }]
    ] as const) {
      expect(Result.getOrThrow(readMessageBody(kind, JSON.stringify(body)))).toEqual(body)
    }
  })

  it(`refuse more than ${longestBody} characters, and a key`, () => {
    expect(refuseMessageText("x".repeat(longestBody))).toBeUndefined()
    expect(refuseMessageText("x".repeat(longestBody + 1))?.rule).toBe("message-too-long")
    expect(refuseMessageText(`password: ${"a1b2".repeat(4)}`)?.rule).toBe("no-key")
  })

  it("name a file in place of a long body", () => {
    const file = { file: ".mstack/x y.md", sha256: sha256("x") }
    expect(readBodyFile(printBodyFile(file))).toEqual(file)
    expect(readBodyFile("hello\n")).toBeUndefined()
  })

  it("travel in the channel of their change", () => {
    expect(changeChannel(ChangeName.make("a-b"))).toBe("change/a-b")
  })
})

describe("events", () => {
  it.each([
    "session.started", "account.used", "message.dropped", "serve.ended", "change.merged", "flag",
    "change.opened", "change.submitted", "change.approved", "duty.waited", "request.accepted"
  ])("%s is one", (kind) => {
    expect(Schema.is(EventKind)(kind)).toBe(true)
  })
  it.each(["session", "session.", "other.thing", "change.nothing", "duty.nothing", "request.other", "check.Started"])("%s is not", (kind) => {
    expect(Schema.is(EventKind)(kind)).toBe(false)
  })
  it("with a schema are events", () => {
    expect(Object.keys(eventData).filter((kind) => !Schema.is(EventKind)(kind))).toEqual([])
  })
  it("retain the fields of events recorded without a message", () => {
    const fields = {
      "change.opened": ["change", "by"],
      "change.submitted": ["change", "submission", "commit"],
      "change.approved": ["change", "commit", "by"],
      "duty.waited": ["duty", "role", "waits_for", "seconds"],
      "request.accepted": ["request"],
      "serve.ended": ["change", "side", "seconds", "peak_mib"]
    }
    for (const kind of Object.keys(fields) as Array<keyof typeof fields>) {
      expect(Object.keys(eventData[kind].fields), kind).toEqual(fields[kind])
    }
  })
})

describe("duties", () => {
  it("retain the kinds and the messages that announce each duty", () => {
    const announcements = {
      write: [
        "change.assigned", "checks.failed", "review.failed", "change.directed", "merge.conflict", "merge.failed"
      ],
      review: ["review.requested"],
      "resolve-review": ["duty"],
      answer: ["question"],
      pending: ["pending"],
      research: ["research.asked"],
      "take-request": ["request.confirmed", "product.closed"],
      "apply-answer": ["decision.answered"],
      document: ["duty"],
      operate: ["duty"],
      infrastructure: [
        "trigger.near", "credential.due", "deploy.finished", "deploy.failed", "leak.detected", "provider.notice",
        "spend.over", "restore.due", "goal.changed", "duty"
      ],
      flag: ["flag"],
      show: ["decision.asked", "notice", "request.done", "product.answered"],
      product: ["product.asked", "product.replied"]
    }
    expect(dutyKindNames).toEqual(Object.keys(announcements))
    for (const name of dutyKindNames) expect(dutyKinds[name].announced_by, name).toEqual(announcements[name])
    expect(SupervisorDuty.literals).toEqual(["check", "merge", "open", "post", "save"])
  })

  it("retain the reasons for a wait stored in duty_state", () => {
    expect(WaitsFor.literals).toEqual(["memory", "check slot", "account", "owner", "check", "reply", "cto", "limit"])
  })

  it("have an id that says what they are", () => {
    const parts = { kind: "show", subject: "decision/2026-12-23-x", address: Address.make("controller") } as const
    expect(dutyId(parts)).toBe("show:decision/2026-12-23-x:controller")
    expect(parseDutyId(dutyId(parts))).toEqual(parts)
    expect(() => dutyId({ ...parts, subject: "" })).toThrow()
  })

  it("reads waits of the stopped review, including the legacy duty", () => {
    const decode = Schema.decodeUnknownSync(eventData["duty.waited"])
    for (const [name, kind] of [["rethink", "resolve-review"], ["resolve-review", "resolve-review"]] as const) {
      const duty = `${name}:late:general-cto`
      const data = decode({ duty, role: "general-cto", waits_for: "memory", seconds: 1 })
      expect(data.duty).toBe(duty)
      expect(parseDutyId(data.duty)).toEqual({ kind, subject: "late", address: "general-cto" })
    }
    expect(Schema.is(DutyId)("approve:late:general-cto")).toBe(false)
  })

  it("have the same revision for the same facts, and another for others", () => {
    const [a, b] = [Commit.make("aaaaaaaa"), Commit.make("bbbbbbbb")]
    expect(dutyRevision("document", { merges: [a, b] })).toBe(dutyRevision("document", { merges: [b, a] }))
    expect(dutyRevision("document", { merges: [a] })).not.toBe(dutyRevision("document", { merges: [a, b] }))
    const write = { submission: 1, sent_back: null, full_checks: null }
    expect(dutyRevision("write", { full_checks: null, sent_back: null, submission: 1 })).toBe(dutyRevision("write", write))
    expect(dutyRevision("write", { ...write, full_checks: "failed" })).not.toBe(dutyRevision("write", write))
    expect(dutyRevision("take-request", { rev: 3, sheet: null })).toBe(sha256("[3,null]"))
    expect(() => dutyRevision("take-request", { rev: 0, sheet: null })).toThrow()
  })

  it("say what sent a change back with one id for each time, and never with an empty one", () => {
    const [key, at, base, batch] = [TreeKey.make("a".repeat(64)), Time.make("2026-12-23T10:00:00.000Z"), Commit.make("1a2b3c4d"), BatchId.make("b-0192")]
    const all = [
      [sentBack({ by: "checks.failed", tree_key: key }), "checks.failed", key],
      [sentBack({ by: "review.failed", review: uuid }), "review.failed", uuid],
      [sentBack({ by: "change.directed", at }), "change.directed", at],
      [sentBack({ by: "merge.conflict", base }), "merge.conflict", base],
      [sentBack({ by: "merge.conflict", batch }), "merge.conflict", batch],
      [sentBack({ by: "merge.failed", batch }), "merge.failed", batch]
    ] as const
    for (const [made, by, id] of all) expect(made).toEqual({ by, id })
    const revisions = all.map(([sent_back]) => dutyRevision("write", { submission: 1, sent_back, full_checks: null }))
    expect(new Set(revisions).size).toBe(all.length)
    for (const id of ["", " ", uuid]) {
      expect(() => dutyRevision("write", { submission: 1, sent_back: { by: "merge.failed", id: id as never }, full_checks: null })).toThrow()
    }
  })

  it("have a new message for each attempt, and the same one for the same attempt", () => {
    const duty = dutyId({ kind: "write", subject: "a", address: Address.make("writer/a") })
    const message = { duty, revision: Sha256.make("0".repeat(64)), given: 0, attempt: 0 }
    const ids = [message, { ...message, attempt: 1 }, { ...message, given: 1 }, { ...message, revision: sha256("x") }].map(dutyMessageId)
    expect(new Set(ids).size).toBe(4)
    expect(dutyMessageId({ ...message })).toBe(ids[0])
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it("give priority to owner waits, merges and reviews", () => {
    const at = Time.make("2026-12-23T10:00:00.000Z")
    const rev = { rev: 1 }
    const each: { readonly [K in DutyKind]: readonly [priority: number, facts: DutyFacts<K>] } = {
      write: [6, { submission: null, sent_back: null, full_checks: null }],
      review: [3, { submission: 1, round: 1, directed_at: null }],
      "resolve-review": [3, { submission: 1, held_at: at }],
      answer: [4, { question: uuid }],
      pending: [4, rev],
      research: [6, { question: sha256("x") }],
      "take-request": [1, { rev: 1, sheet: null }],
      "apply-answer": [1, rev],
      document: [6, { merges: [] }],
      operate: [6, { runbook: Slug.make("backup"), due_at: at }],
      infrastructure: [6, { event: uuid, kind: "trigger.near", full: false, rev: null }],
      flag: [4, { flag: uuid }],
      show: [1, { text: sha256("x") }],
      product: [6, { for: "question", rev: 1 }]
    }
    expect(Object.keys(each)).toEqual(dutyKindNames)
    for (const kind of dutyKindNames) expect([kind, dutyPriority(kind, each[kind][1] as never)]).toEqual([kind, each[kind][0]])
    expect(dutyPriority("write", { submission: 1, sent_back: sentBack({ by: "review.failed", review: uuid }), full_checks: null })).toBe(4)
    // The owner waits for a sheet
    expect(dutyPriority("product", { for: "sheet", rev: 1 })).toBe(1)
    expect([checkPriority({ suite: "quick", ofBatch: false }), checkPriority({ suite: "full", ofBatch: false }), checkPriority({ suite: "full", ofBatch: true })]).toEqual([3, 5, 2])
  })
})

describe("stages", () => {
  it("retain the stage order and who owes the next step", () => {
    expect(Stage.literals).toEqual(["merged", "abandoned", "queued", "writing", "checking", "reviewing", "approving"])
    expect(Object.keys(stageOwner)).toEqual(Stage.literals)
    expect(stageOwner).toEqual({
      merged: null, abandoned: null, queued: null, writing: "writer", checking: null, reviewing: "reviewer", approving: null
    })
  })
})
