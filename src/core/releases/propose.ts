import { Effect } from "effect"
import { today } from "../architectures/proposed.ts"
import { writeHeld } from "../architectures/write.ts"
import { emptyParts, leakRunbook } from "../infrastructure/leak-runbook.ts"
import { slugOf } from "../owner/titles.ts"
import type { Call, ProgramError } from "../program/contract.ts"
import { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import type { Uuid } from "../schema/ids.ts"
import type { Decision } from "../schema/records/decision.ts"
import type { Release } from "../schema/records/release.ts"
import type { RecordOf } from "../schema/records/record.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { OwnerText } from "../services/owner-text.ts"
import { Records } from "../services/records.ts"
import type { NewRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { ProjectWrites } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { refuse } from "../stages/work/refuse.ts"
import { ownerText } from "../../owner-text/index.ts"
import { finishAnswer } from "./close.ts"
import { contentsOf, lastReleased } from "./contents.ts"
import { headNow } from "./head.ts"

// `release propose`: the head of the reviewed base, to one environment, as a decision of the owner.

const controller = Address.make("controller")

export interface Proposed {
  readonly id: DatedId
  readonly decision: DatedId
  readonly environment: string
  readonly destructive: boolean
}

/** The stage, and the runbook of a leak: what a project has before anything of it goes to production. */
const holdReady = Effect.gen(function*() {
  const records = yield* Records
  if ((yield* records.find("architecture-target"))?.value.header.stage == null) {
    return yield* refuse("no-stage", "the project is in no stage, so nobody decided how it runs in production", "The first stage is entered when its architecture is decided: `architecture ask` with `--kind target`, and then with `--kind stage`")
  }
  const empty = emptyParts((yield* records.find("runbook", leakRunbook))?.value)
  if (empty.length > 0) {
    return yield* refuse("leak-runbook", `the runbook \`${leakRunbook}\` says nothing under ${empty.map((one) => `«${one}»`).join(", ")}`, `Write it with \`record put runbook ${leakRunbook}\`: what is done when a credential leaks is written before anything is in production`)
  }
})

/** The first name of that day that nobody has. */
const freeId = (name: string, taken: ReadonlyArray<string>) => {
  for (let count = 1;; count += 1) {
    const id = count === 1 ? name : `${name}-${count}`
    if (!taken.includes(id)) return DatedId.make(id)
  }
}

const texts = Effect.gen(function*() {
  const { value } = yield* (yield* Records).get("project")
  return yield* Effect.flatMap(OwnerText, (all) => all.group("releases")).pipe(Effect.provide(ownerText(value.header.owner_language)))
})

/** What is left once the records are there: the owner's chat is told, and what was asked before waits no more. */
const settle = Effect.fnUntraced(function*(intent: Uuid, by: Address, decision: DatedId, also: (tx: ProjectWrites) => ReturnType<typeof keepAnswer>) {
  const records = yield* Records
  const over = (yield* records.list("decision")).filter(({ value: { header } }) => header.release !== undefined && header.state === "withdrawn").map(({ id }) => id)
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("intent", { id: intent, done_at: null })) === undefined) return
      if (over.length > 0) yield* tx.update("inbox", { address: controller, subject: { in: over }, state: { in: ["waiting", "given"] } }, { state: "done" })
      yield* tx.send({ kind: "decision.asked", from: by, to: controller, subject: decision, body: { decision } })
      yield* tx.settle(intent)
      yield* also(tx)
    })
  )
})

export const proposeRelease = Effect.fnUntraced(function*({ environment, page }: { readonly environment: string; readonly page?: string | undefined }, { address }: RoleCaller, call: Call) {
  const records = yield* Records
  const store = yield* Store
  for (const row of yield* store.rows("intent", { kind: "release", done_at: null }, { order: ["at"] })) yield* finishRelease(row)

  const say = yield* texts
  let intent: { readonly row: Uuid; readonly subject: string } | undefined
  let done: Proposed | undefined

  const make = Effect.gen(function*() {
    yield* holdReady
    const head = yield* headNow
    const all = yield* records.list("release")
    const pending = all.filter(({ value: { header } }) => header.state === "pending" && header.environment === environment)
    const decisions = yield* records.list("decision")
    const same = pending.find(({ value }) => value.header.shown === head)
    if (same !== undefined) {
      return yield* refuse("release-open", `\`${same.id}\` is of this same head, and waits for the owner`, "Wait for his answer: it comes as a message. When the head moves, propose again and this one ends by itself")
    }
    const last = yield* lastReleased(environment)
    if (last === head) return yield* refuse("release-open", `the head is what \`${environment}\` has already`, "There is nothing new to release")
    const { changes, lost, readApart } = yield* contentsOf(head, last)

    const day = yield* today
    const slug = slugOf(environment) || "environment"
    const id = freeId(`${day}-${slug}`, all.map((one) => one.id))
    const decision = freeId(`${day}-release-${slug}`, decisions.map((one) => one.id))
    const destructive = lost.length > 0
    if (intent?.subject !== id) {
      // Somebody took that name meanwhile
      if (intent !== undefined) yield* store.transaction((tx) => tx.settle(intent!.row))
      intent = { subject: id, row: yield* store.transaction((tx) => tx.intend({ kind: "release", subject: id, data: { does: "propose" } })) }
    }
    const release: RecordOf<Release> = {
      header: { format: "2.0", rev: 1, state: "pending", environment, destructive, shown: head, head: null, approved_at: null, result: null, health: null, log: null },
      before: `# The head of the reviewed base proposed for ${environment}\n`,
      sections: []
    }
    const { case: its, no, question, yes } = say.decision({ environment, changes, lost, readApart, page, isFirst: last === undefined })
    const asked: RecordOf<Decision> = {
      header: {
        format: "2.0",
        rev: 1,
        kind: "release",
        state: "asked",
        asked_by: address,
        blocks: [],
        release: id,
        options: [{ key: "A", text: yes, cost: say.free, recommended: true }, { key: "B", text: no, cost: say.free }],
        answer: null
      },
      before: `# ${question}\n\n`,
      sections: [{ heading: "Caso", text: `\n${its}\n` }]
    }
    const over = decisions.filter(({ value: { header } }) =>
      header.state === "asked" && header.release !== undefined && (pending.some((one) => one.id === header.release) || all.find((one) => one.id === header.release)?.value.header.state !== "pending"))
    done = { id, decision, environment, destructive }
    return {
      records: [
        { kind: "release", id, rev: 0, value: release },
        { kind: "decision", id: decision, rev: 0, value: asked },
        ...pending.map((one): NewRecord => ({ kind: "release", id: one.id, rev: one.value.header.rev, value: { ...one.value, header: { ...one.value.header, state: "expired" } } })),
        ...over.map((one): NewRecord => ({ kind: "decision", id: one.id, rev: one.value.header.rev, value: { ...one.value, header: { ...one.value.header, state: "withdrawn" } } }))
      ],
      message: `Propose the release ${id}`,
      by: address
    } satisfies Parameters<Records["Service"]["write"]>[0]
  })
  yield* writeHeld(make, ["release", "runbook"]).pipe(
    Effect.tapError((error) => intent === undefined || error._tag !== "Refused" ? Effect.void : store.transaction((tx) => tx.settle(intent!.row)))
  )
  const output = done!
  yield* settle(intent!.row, address, output.decision, (tx) => keepAnswer(tx, call, output))
  return output
})

/** For the recovery of the supervisor, and for the next one that proposes. The records say how far it got. */
export const finishRelease: (row: IntentRow) => Effect.Effect<void, ProgramError, Records | Store | Effect.Services<typeof headNow>> = Effect.fnUntraced(function*(row: IntentRow) {
  if (yield* finishAnswer(row)) return
  const asked = (yield* (yield* Records).list("decision")).find(({ value }) => value.header.release === row.subject)
  if (asked !== undefined && asked.value.header.asked_by !== "supervisor" && asked.value.header.asked_by !== "not recorded") {
    return yield* settle(row.id, asked.value.header.asked_by, asked.id as DatedId, () => Effect.void)
  }
  yield* (yield* Store).transaction((tx) => tx.settle(row.id))
})
