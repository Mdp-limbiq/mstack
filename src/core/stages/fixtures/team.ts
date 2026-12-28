import { Context, Effect, Layer, Result } from "effect"
import { randomUUID } from "node:crypto"
import { Place } from "../../program/place.ts"
import type { Project } from "../../program/place.ts"
import type { Caller } from "../../program/caller.ts"
import type { AnyProgram } from "../../program/contract.ts"
import { execute } from "../../program/execute.ts"
import { traceOf } from "../../program/trace.ts"
import { layerStore as inFile } from "../../state/index.ts"
import { layerRecords as inBranch } from "../../records/service.ts"
import { Address, roleOf } from "../../schema/address.ts"
import { printMarkdown } from "../../schema/codec.ts"
import { dutyId, dutyRevision } from "../../schema/duties.ts"
import { AccountId, BatchId, ChangeName, Commit, Slug, Time, Uuid } from "../../schema/ids.ts"
import type { TeamRole } from "../../schema/ids.ts"
import { readMessageBody } from "../../schema/message-text.ts"
import type { MessageKind } from "../../schema/messages.ts"
import type { BacklogItem } from "../../schema/records/backlog.ts"
import type { BatchRow, SessionRow } from "../../schema/tables/index.ts"
import { Duties } from "../../services/duties.ts"
import { Files, Git, Processes } from "../../services/platform.ts"
import { Stages } from "../../services/stages.ts"
import type { ChangeNow } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { Sandbox, Tree } from "../../services/tree.ts"
import { Workspaces } from "../../services/workspaces.ts"
import { layerSystem } from "../../../platform/layer.ts"
import abandon from "../../../programs/abandon.ts"
import direct from "../../../programs/direct.ts"
import open from "../../../programs/open.ts"
import review from "../../../programs/review.ts"
import submit from "../../../programs/submit.ts"
import { now, pass, setClock } from "../../../../test/support/clock.ts"
import { layerRecords } from "../../../../test/support/records.ts"
import type { RecordsOptions } from "../../../../test/support/records.ts"
import { layerMachineStore, layerStore } from "../../../../test/support/store.ts"
import { makeWorld } from "../../../../test/support/world.ts"
import type { World, WorldOptions } from "../../../../test/support/world.ts"
import { ownerText } from "../../../owner-text/index.ts"
import { layerGuidance } from "../../guidance/index.ts"
import { enqueue } from "../../tree/approve.ts"
import { layerChecks as queueChecks } from "../../tree/checks.ts"
import { layerAdmission } from "../../tree/fixtures/host.ts"
import { layerTree as queueTree } from "../../tree/tree.ts"
import { layerWorkspaces } from "../../workspaces/index.ts"
import { layerStages, sentBackOf } from "../index.ts"
import { layerChecks, layerTree, runChecks } from "./tree.ts"

// A project with its team, and nobody that thinks: the test says what each role does. The programs, git, the folders and
// the checks are the real ones. The records and the store are the ones of `test/support`.

export class Computer extends Context.Service<Computer, World>()("test/World") {}

export interface TeamOptions {
  readonly world?: WorldOptions
  readonly records?: RecordsOptions
  /** The records in the branch of the world, with the real service. Their files are the ones of `world`. */
  readonly realRecords?: boolean
  /** The store in its file, for a test with more than one process. */
  readonly realStore?: boolean
  readonly realQueue?: boolean
  readonly sandbox?: Layer.Layer<Sandbox>
  readonly prepared?: string
}

/** Lets everything through. The real one is tried in the tests of the workspaces. */
const openSandbox = Layer.succeed(Sandbox, { confine: ([program, ...args]) => Effect.succeed({ program, args }) })

/** What the writer or the reviewer of a change owes now, with the revision that its facts give. */
const owedBy = ({ facts, owes, round, stage }: ChangeNow) => {
  if (owes === null || facts.reviewResolution?.state === "held" || (stage !== "writing" && stage !== "reviewing")) return undefined
  const { change: { name }, full, last } = facts
  const kind = stage === "writing" ? "write" as const : "review" as const
  const directed_at = facts.directions.filter(({ submission, to }) => to === "reviewer" && submission === last?.number).at(-1)?.at ?? null
  const revision = kind === "write"
    ? dutyRevision(kind, { submission: last?.number ?? null, sent_back: sentBackOf(facts) ?? null, full_checks: full === "passed" || full === "failed" ? full : null })
    : dutyRevision(kind, { submission: last!.number, round, directed_at })
  return { id: dutyId({ kind, subject: name, address: owes }), address: owes, kind, subject: name, revision }
}

/** Only what `direct` asks for. */
const layerDuties = Layer.effect(Duties, Effect.map(Effect.all([Store, Stages]), ([store, stages]) => ({
  now: Effect.gen(function*() {
    const all = (yield* stages.open).flatMap((one) => {
      const owed = owedBy(one)
      return owed === undefined ? [] : [{ ...owed, since: one.since, class: 4 as const, priority: 4 as const, says: "It is owed" }]
    })
    return yield* Effect.forEach(all, (one) =>
      Effect.map(store.row("duty_state", { duty: one.id, revision: one.revision }), (row) => {
        const { attempt, given, passed_to, waits_for } = row ?? { attempt: 0, given: 0, passed_to: null, waits_for: null }
        return { ...one, attempt, given, passed_to, waits_for }
      }))
  }),
  holds: () => Effect.succeed(true),
  message: () => Effect.die("no duty is given here")
})))

const layerPlace = Layer.effect(Place, Effect.map(Computer, ({ home, mstackHome, project }) => {
  const one: Project = { name: "facturas", path: project, host: null, controller: undefined }
  return { project: Effect.succeed(one), projects: Effect.succeed([one]), controller: Effect.succeed(undefined), folder: home, mstackHome, env: process.env }
}))

export const layerTeam = (options: TeamOptions = {}) =>
  layerGuidance.pipe(
    Layer.provideMerge(Layer.mergeAll(layerWorkspaces, layerDuties)),
    Layer.provideMerge(options.realQueue ? queueChecks.pipe(Layer.provide(layerAdmission)) : layerChecks(options.prepared)),
    Layer.provideMerge(layerStages),
    Layer.provideMerge(options.realQueue ? queueTree : layerTree),
    Layer.provideMerge(Layer.mergeAll(layerPlace, options.realStore ? inFile.pipe(Layer.provide(layerPlace)) : layerStore, layerMachineStore, ownerText("es"), options.realRecords ? inBranch.pipe(Layer.provide(layerPlace)) : layerRecords(options.records), options.sandbox ?? openSandbox)),
    Layer.provideMerge(Layer.effect(Computer, Effect.andThen(setClock(), makeWorld(options.world)))),
    Layer.provideMerge(layerSystem)
  )

// ---------------------------------------------------------------- who does what

export const cto = Address.make("general-cto")
export const writerOf = (change: string) => Address.make(`writer/${change}`)
export const reviewerOf = (change: string) => Address.make(`reviewer/${change}`)
export const named = (change: string) => ChangeName.make(change)

/** The session of an address, as the host writes it. */
export const sessionOf = Effect.fnUntraced(function*(address: Address, values: Partial<SessionRow> = {}) {
  const store = yield* Store
  const known = yield* store.row("session", { address, state: { not: "ended" } })
  if (known !== undefined) return known
  const [role, change] = address.split("/")
  const row: SessionRow = {
    id: Uuid.make(randomUUID()),
    address,
    role: roleOf(address) as TeamRole,
    change: role === "writer" || role === "reviewer" ? named(change ?? "") : null,
    account: AccountId.make("codex-1"),
    model: role === "reviewer" ? "model-b" : "model-a",
    effort: "high",
    workspace: "its folder",
    wanted: "run",
    state: "busy",
    dsh_session: null,
    brief_path: null,
    brief_sha256: null,
    turn: 1,
    tokens: 0,
    last_seen_at: Time.make(yield* now),
    end_reason: null,
    ...values
  }
  yield* store.transaction((tx) => tx.insert("session", row))
  return row
})

export interface Asked {
  readonly filled?: Readonly<Record<string, unknown>>
  readonly requestId?: Uuid
}

/** Runs a program for a caller, and gives its result as it is printed with `--json`. */
export const call = Effect.fnUntraced(function*(program: AnyProgram, caller: Caller, given: Readonly<Record<string, unknown>>, { filled, requestId }: Asked = {}) {
  const parts: Array<string> = []
  const id = requestId ?? Uuid.make(randomUUID())
  yield* execute(program, {
    word: "only",
    given: { ...given, ...filled },
    call: { caller, requestId: id },
    format: "json",
    repeatable: requestId !== undefined,
    trace: traceOf({ requestId: id, program: program.name, startedAt: performance.now() }, given),
    warn: () => Effect.void
  }, (text) => Effect.sync(() => void parts.push(text))) as Effect.Effect<unknown, { readonly _tag: string; readonly rule?: string; readonly says?: string }, Everything>
  return JSON.parse(parts.join("")) as any
})
type Everything = Layer.Success<ReturnType<typeof layerTeam>>

export const as = Effect.fnUntraced(function*(address: Address, program: AnyProgram, given: Readonly<Record<string, unknown>>, asked: Asked = {}) {
  const { change, id, role } = yield* sessionOf(address)
  const caller: Caller = { _tag: "Role", role, address, session: id, ...(change === null ? {} : { change }) }
  return yield* call(program, caller, given, asked)
})

/** The rule that refused it. Anything else that happens is given whole, so that the test shows it. */
export const refusal = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.result(run), (ended) =>
    Result.isSuccess(ended) ? { did: ended.success } : (ended.failure as { readonly rule?: string }).rule ?? ended.failure)

// ---------------------------------------------------------------- what is in the records

const item: typeof BacklogItem.Encoded = {
  format: "2.0",
  rev: 1,
  id: "WEB-001",
  line: "web",
  milestone: null,
  priority: 1,
  state: "open",
  request: "upkeep",
  after: [],
  blocked_by: null,
  serves: "The invoices keep their date",
  opens: "itself",
  kind: "fix",
  goal: "An invoice keeps its date",
  left_out: "The date of the receipts",
  proof: "The case of the 31st, that fails today",
  touches: ["src/dates.txt"]
}
export const itemFile = (values: Partial<typeof BacklogItem.Encoded> = {}): Readonly<Record<string, string>> => {
  const header = { ...item, ...values }
  const text = printMarkdown({ header, before: `# The date of ${header.id}\n`, sections: [] })
  if (Result.isFailure(text)) throw text.failure
  return { [`backlog/${header.id}.md`]: text.success }
}

/** `WEB-001` to `WEB-005`, each one with a file of its own. */
export const someItems = Object.assign({}, ...[1, 2, 3, 4, 5].map((at) => itemFile({ id: `WEB-00${at}`, touches: [`src/part-${at}.txt`] }))) as Readonly<Record<string, string>>

// ---------------------------------------------------------------- the steps

export const openChange = (name: string, given: Readonly<Record<string, unknown>> = {}) =>
  as(cto, open, { name, item: "WEB-001", kind: "fix", ...given })

/** What a writer does in its folder, with its own git. */
export const write = Effect.fnUntraced(function*(name: string, contents: Readonly<Record<string, string | null>>, by = writerOf(name)) {
  const folder = (yield* Workspaces).folderOf(by)
  const files = yield* Files
  const { env } = yield* Computer
  yield* Effect.forEach(Object.entries(contents), ([path, text]) =>
    text === null ? files.remove(`${folder}/${path}`) : files.write(`${folder}/${path}`, text))
  const processes = yield* Processes
  const git = (...args: ReadonlyArray<string>) =>
    Effect.map(processes.run("git", ["-C", folder, ...args], { cleanEnv: true, env }), ({ stdout }) => stdout.trim())
  yield* git("add", "--all")
  yield* git("commit", "--quiet", "--allow-empty", "-m", "Work")
  return Commit.make(yield* git("rev-parse", "HEAD"))
})

export const report = { text: "The case of the 31st passes" }

export const handOver = (name: string, given: Readonly<Record<string, unknown>> = {}, by = writerOf(name), asked: Asked = {}) =>
  as(by, submit, { ...report, ...given }, asked)

/** `submit`, with the supervisor running the quick checks while it waits. */
export const submitted = Effect.fnUntraced(function*(name: string, given: Readonly<Record<string, unknown>> = {}, by = writerOf(name)) {
  yield* pass("1 minute")
  const store = yield* Store
  const before = yield* store.rows("submission", { change: named(name) })
  const waits = store.waitFor(store.row("session", { address: by, state: "waiting" }))
  yield* sessionOf(by)
  const [answer] = yield* Effect.all([
    handOver(name, given, by),
    Effect.andThen(waits, runChecks(named(name), "quick"))
  ], { concurrency: "unbounded" })
  const after = yield* store.rows("submission", { change: named(name) })
  if (after.length !== before.length + 1) return yield* Effect.die(`${name} handed nothing over`)
  return answer
})

/** A new session reads the last submission, as the supervisor opens it. */
export const beginReview = Effect.fnUntraced(function*(name: string) {
  const store = yield* Store
  const { facts: { last }, round, scope } = yield* (yield* Stages).of(named(name))
  yield* store.transaction((tx) => tx.update("session", { address: reviewerOf(name) }, { state: "ended" }))
  const { id: session } = yield* sessionOf(reviewerOf(name))
  const id = Uuid.make(randomUUID())
  const at = Time.make(yield* pass("1 minute"))
  yield* store.transaction((tx) =>
    tx.insert("review", {
      id, subject_kind: "change", subject: Slug.make(name), submission: last!.number, architecture_rev: null, mode: null, point: null, round, scope, session, state: "running", text_path: null, text_sha256: null, at
    }))
  return { id, session, round, scope, commit: last!.commit }
})

export const answers = ["harm", "danger"].map((row) => ({ row, ran: "npm test", base: "it fails", branch: "it passes" }))
export const finding = { id: "f1", text: "src/dates.txt:3: the case of the 31st gives the 30th" }

export const verdict = Effect.fnUntraced(function*(name: string, given: Readonly<Record<string, unknown>>, asked: Asked = {}) {
  yield* pass("1 minute")
  const last = yield* (yield* Store).row("submission", { change: named(name) }, { order: ["-number"] })
  return yield* as(reviewerOf(name), review, { answers, ...given }, { ...asked, filled: { commit: last?.commit, ...asked.filled } })
})
export const passes = (name: string) => Effect.andThen(beginReview(name), verdict(name, { verdict: "pass" }))
export const fails = (name: string, findings: ReadonlyArray<unknown> = [finding]) => Effect.andThen(beginReview(name), verdict(name, { verdict: "fail", findings }))

export const directs = (name: string, given: Readonly<Record<string, unknown>> = {}, by = cto) =>
  Effect.andThen(pass("1 minute"), as(by, direct, { change: name, text: "Do it in the parser", ...given }))
export const abandons = (name: string, given: Readonly<Record<string, unknown>> = {}, by = cto) =>
  Effect.andThen(pass("1 minute"), as(by, abandon, { change: name, reason: "It does not pay", ...given }))

/** Run just the supervisor's admission step, leaving the batch for the test. */
export const approves = (name: string) => enqueue(named(name))

/** What a pass of the queue writes about one change. */
export const batchEnds = Effect.fnUntraced(function*(name: string, result: "waiting" | "merged" | "conflict" | "failed", state: BatchRow["state"] = result === "merged" ? "merged" : "failed") {
  const store = yield* Store
  const stages = yield* Stages
  const { project } = yield* Computer
  yield* pass("1 minute")
  const change = named(name)
  const last = (yield* store.row("submission", { change }, { order: ["-number"] }))!
  const base = yield* (yield* Tree).base
  const id = BatchId.make(`b-000${(yield* store.rows("batch")).length + 1}`)
  const tip = Commit.make(yield* (yield* Git).treeOf(project, last.commit))
  yield* store.transaction((tx) =>
    stages.announce(tx, change, Effect.gen(function*() {
      yield* tx.insert("batch", { id, base_commit: base, tip_commit: last.commit, tip_tree: tip, state, at: tx.at })
      yield* tx.insert("batch_member", { batch: id, change, submission: last.number, position: 1, link_commit: last.commit, result })
      if (result === "merged") yield* tx.update("change", { name: change }, { state: "merged", ended_at: tx.at })
    })))
  return id
})

// ---------------------------------------------------------------- what is looked at

export const stageOf = (name: string) => Effect.map(Effect.flatMap(Stages, (stages) => stages.of(named(name))), ({ stage }) => stage)

export interface Told {
  readonly kind: MessageKind
  readonly from: string
  readonly to: string
  readonly copy_to: string | null
  readonly wakes: string
  readonly body: any
}

/** What was sent about a change since the last time that it was asked. */
export const news = Effect.fnUntraced(function*(name: string) {
  const store = yield* Store
  const events = yield* store.rows("event", { subject: name }, { order: ["seq"] })
  const sent = yield* Effect.forEach(events, ({ data, seq }) =>
    Effect.gen(function*() {
      const message = (data as { readonly message?: Uuid }).message
      const row = message === undefined ? undefined : yield* store.row("outbox", { message, posted_at: null })
      if (row === undefined) return []
      const text = yield* store.readText({ path: row.body_path, sha256: row.body_sha256 })
      const body = yield* Effect.fromResult(readMessageBody(row.kind, text))
      yield* store.transaction((tx) => tx.update("outbox", { message: row.message }, { posted_at: tx.at }))
      const told: Told = { kind: row.kind, from: row.from_address, to: row.address, copy_to: row.copy_to, wakes: row.wakes, body }
      return [{ seq, told }]
    }))
  return sent.flat().sort((a, b) => a.seq - b.seq).map(({ told }) => told)
})
export const kindsOf = (all: ReadonlyArray<Told>) => all.map(({ kind, to }) => `${kind} to ${to}`)
export { runChecks }
