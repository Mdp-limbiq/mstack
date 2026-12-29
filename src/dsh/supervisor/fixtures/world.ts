import type { Context as Cordis } from "@deepseek-ai/cordis"
import { Effect, Layer, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { someDay } from "../../../../test/support/clock.ts"
import { layerRecords } from "../../../../test/support/records.ts"
import type { RecordsOptions } from "../../../../test/support/records.ts"
import { layerMachineStore, layerStore } from "../../../../test/support/store.ts"
import { Address } from "../../../core/schema/address.ts"
import { dutyId, dutyMessageId } from "../../../core/schema/duties.ts"
import { Unavailable } from "../../../core/schema/errors.ts"
import { sha256 } from "../../../core/schema/hash.ts"
import { ChangeName, Commit, DatedId, Effort, Line, Slug, Time, TreeKey, Uuid } from "../../../core/schema/ids.ts"
import type { Need } from "../../../core/services/capabilities.ts"
import type { MessageKind, Wakes } from "../../../core/schema/messages.ts"
import type { Stage } from "../../../core/schema/stages.ts"
import { Credentials } from "../../../core/services/accounts.ts"
import { Bus } from "../../../core/services/bus.ts"
import { CallLog } from "../../../core/services/call-log.ts"
import { Duties } from "../../../core/services/duties.ts"
import type { OwedNow } from "../../../core/services/duties.ts"
import { layerAdmissionAtRest } from "../../../core/admission/fixtures/at-rest.ts"
import { Place } from "../../../core/program/place.ts"
import { Files, Git, Locks, Processes } from "../../../core/services/platform.ts"
import { Guidance } from "../../../core/services/guidance.ts"
import { Goals, Jobs, Schedules, Sessions } from "../../../core/services/host.ts"
import type { EndOfTurn, SessionEvent, WhereItIs } from "../../../core/services/host.ts"
import { Stages } from "../../../core/services/stages.ts"
import type { ChangeNow } from "../../../core/services/stages.ts"
import { Store } from "../../../core/services/store.ts"
import { Checks, Sandbox, Tree } from "../../../core/services/tree.ts"
import { Workspaces } from "../../../core/services/workspaces.ts"
import { Dsh } from "../../roles/dsh.ts"
import { Programs } from "../../roles/programs.ts"
import { layerAtWork } from "../at-work.ts"
import { keepEvent } from "../fibers/turns.ts"
import { Finish } from "../finish.ts"
import { layerAccounts } from "./accounts.ts"

export const cto = Address.make("general-cto")
export const lineCto = Address.make("line-cto/web")
export const dates = ChangeName.make("dates")
export const writer = Address.make("writer/dates")
export const reviewer = Address.make("reviewer/dates")
export const commit = Commit.make("a".repeat(40))
export const why = new Unavailable({ needs: "dsh", says: "it has no such model" })

export const duty: OwedNow = {
  id: dutyId({ kind: "take-request", subject: "2026-12-22-fechas", address: cto }),
  kind: "take-request",
  subject: "2026-12-22-fechas",
  address: cto,
  since: Time.make("2026-12-22T10:00:00.000Z"),
  revision: sha256("rev 1"),
  class: 1,
  priority: 1,
  says: "The request is confirmed. Open its items.",
  given: 0,
  attempt: 0,
  waits_for: null,
  passed_to: null
}

/** Everything of that dsh is gone: no line of it runs after this one. */
export const dshEnds = new Error("dsh ended")

interface Options {
  readonly opens: boolean
  /** What is owed. A test takes away what was done. */
  readonly owed?: ReadonlyArray<OwedNow>
  readonly records?: RecordsOptions
  /** Whether what is owed is still owed when it is asked again. */
  readonly holds?: boolean
  readonly events?: Stream.Stream<SessionEvent>
  /** What takes dsh down when it is asked, as the bug of a session would. A test may change it. */
  readonly kills?: { now: "open" | "resume" | "nothing" }
  /** Of the change `dates`. It may move while a test runs. */
  readonly stage?: { now: Stage }
}

/** With what `duty_state` says of each one, as `Duties` gives them. */
const owedNow = ({ owed = [] }: Options) => (store: Store["Service"]) =>
  Effect.forEach(owed, (one) =>
    Effect.map(store.row("duty_state", { duty: one.id, revision: one.revision }), (row) =>
      row === undefined ? one : { ...one, given: row.given, attempt: row.attempt, passed_to: row.passed_to, waits_for: one.waits_for ?? (row.waits_for === "limit" ? null : row.waits_for) }))

/** A fiber or a program may ask for anything of the host. These are there, and nobody calls them. */
export const layerUnused = Layer.mergeAll(
  Layer.mock(Credentials)({}),
  Layer.mock(CallLog)({}),
  Layer.mock(Bus)({ server: () => ({ program: "", args: [], env: {} }) }),
  Layer.mock(Checks)({}),
  Layer.mock(Git)({}),
  Layer.mock(Locks)({}),
  Layer.mock(Programs)({}),
  Layer.mock(Sandbox)({}),
  Layer.mock(Schedules)({ due: Stream.never, setDays: () => Effect.void })
)

/** What was asked of a dsh that opens a session, or none. */
export const world = (options: Options) => {
  const asked: Array<string> = []
  const said: Array<string> = []
  const info: Array<string> = []
  const open = new Set<string>()
  /** Where dsh has each message that it was given, for each session. A model hears all of them, unless a test says another thing. */
  const found = new Map<Uuid, Map<Uuid, WhereItIs>>()
  const fails = { message: false, account: false, close: false }
  /** What dsh does with a session that has to come back. `by another`: somebody else opened it at the same time. */
  const comesBack = { now: "no" as "no" | "yes" | "by another" }
  /** What happens, once, between knowing what is owed and giving it. */
  const meanwhile: { next: Effect.Effect<unknown> } = { next: Effect.void }
  const busy = new Set<string>()
  const tokens = { now: 0 }
  /** `full`: dsh refuses one more job. `apart`: it runs beside who starts it, as in dsh, and its name is taken meanwhile. */
  const jobs = { now: "at once" as "at once" | "apart" | "full" }
  const running = new Set<string>()
  const shortens = { now: Effect.succeed("done" as const) as Effect.Effect<"done"> }
  /** What the guidance says of a role, and what its session has. A test may change it, as a new version of mstack does. */
  const guidance: { system: string; has: ReadonlyArray<Need>; turn: string } = { system: "You are `general-cto`.", has: [], turn: "" }
  /** What was done with the folders of the roles. */
  const folders: Array<string> = []
  const reviews: Array<string> = []
  /** The text and the rounds of the goal of each session. */
  const goals = new Map<string, { readonly text: string; readonly rounds: number }>()
  const one = (what: string) => (plan: { readonly session: Uuid; readonly model: string }) =>
    Effect.suspend(() => {
      asked.push(what)
      if (options.kills?.now === what) return Effect.die(dshEnds)
      const isBack = what !== "resume" || comesBack.now === "yes"
      if (options.opens && (isBack || comesBack.now === "by another")) open.add(plan.session)
      if (!options.opens || !isBack) return Effect.fail(why)
      return Effect.succeed({ dsh_session: plan.session, model: plan.model, effort: Effort.make("high"), has: new Set<never>() })
    })
  const layer = Layer.mergeAll(
    layerRecords(options.records),
    layerAtWork,
    Layer.succeed(Finish, {}),
    Layer.mock(Place)({ folder: "/a", mstackHome: "/b", env: {}, project: Effect.succeed({ name: "facturas", path: "/a" } as never) }),
    Layer.mock(Processes)({}),
    Layer.mock(Files)({ info: () => Effect.succeed(undefined) }),
    Layer.mock(Jobs)({
      start: (name, work) =>
        Effect.suspend(() => {
          const job = { id: name, name, started_at: Time.make(someDay) }
          if (jobs.now === "full") return Effect.fail(new Unavailable({ needs: `dsh: the job ${name}`, says: "background job limit reached for this owner (limit: 10)" }))
          if (jobs.now === "at once") return Effect.as(Effect.ignore(work), job)
          if (running.has(name)) return Effect.succeed(job)
          running.add(name)
          return Effect.as(Effect.forkDetach(Effect.ensuring(Effect.ignore(work), Effect.sync(() => void running.delete(name)))), job)
        })
    }),
    Layer.mock(Goals)({
      create: (session, goal) => Effect.sync(() => void goals.set(session, goal)),
      clear: (session) => Effect.sync(() => void goals.delete(session))
    }),
    Layer.succeed(Dsh, { logger: {
      error: (text: string) => said.push(text),
      warn: (text: string) => said.push(text),
      info: (text: string) => info.push(text)
    } } as unknown as Cordis),
    Layer.mock(Tree)({ base: Effect.succeed(commit) }),
    Layer.mock(Stages)({
      open: Effect.succeed([]),
      ctoOf: () => Effect.succeed(lineCto),
      of: () => Effect.sync(() => ({ stage: options.stage?.now, round: 1, scope: "full", facts: { last: { number: 1, commit } } }) as unknown as ChangeNow)
    }),
    Layer.mock(Workspaces)({
      repair: Effect.sync(() => void folders.push("repair")),
      save: (name) => Effect.sync(() => (folders.push(`save ${name}`), "a" as never)),
      folderOf: () => "/a/folder",
      bringUpToDate: (address) => Effect.sync(() => (folders.push(`bring ${address}`), "/a/folder")),
      makeForReview: () => (reviews.push("made"), Effect.succeed({ base: "/a/folder/base", branch: "/a/folder/branch" } as never))
    }),
    Layer.mock(Guidance)({
      brief: (_address, has) =>
        Effect.sync(() => {
          const system = has.size === 0 ? guidance.system : `${guidance.system} You have ${[...has].join(", ")}.`
          return { text: system, sha256: sha256(""), words: 3, lines: [], turn: guidance.turn, missing: [], system }
        })
    }),
    Layer.effect(Duties, Effect.map(Store, (store) => ({
      now: owedNow(options)(store).pipe(Effect.tap(() => {
        const { next } = meanwhile
        meanwhile.next = Effect.void
        return next
      })),
      holds: ({ id }) => Effect.sync(() => options.holds ?? options.owed?.some((one) => one.id === id) ?? false),
      message: ({ address, attempt, given, id, revision, says, subject }: OwedNow) =>
        Effect.succeed({
          id: dutyMessageId({ duty: id, revision, given, attempt }),
          kind: "duty",
          from: "supervisor",
          to: address,
          subject,
          body: { text: says }
        })
    }))),
    Layer.mock(Sessions)({
      has: () => Effect.succeed(new Set(guidance.has)),
      open: one("open"),
      resume: one("resume"),
      close: (session) => Effect.suspend(() => fails.close ? Effect.fail(why) : Effect.sync(() => void open.delete(session))),
      look: (session) =>
        Effect.sync(() =>
          open.has(session)
            ? { session, idle: !busy.has(session), tokens: tokens.now, last_event_at: Time.make(someDay), tool_running: false }
            : undefined),
      steer: (_session, said) => Effect.sync(() => void asked.push(`into the turn: ${typeof said === "string" ? said : said.text}`)),
      find: (session, messages) => Effect.sync(() => new Map([...found.get(session) ?? []].filter(([id]) => messages.includes(id)))),
      forget: () => Effect.void,
      stop: (session, reason) => Effect.sync(() => (busy.delete(session), void asked.push(`stop: ${reason}`))),
      useAccount: (_session, account) => Effect.suspend(() => fails.account ? Effect.fail(why) : Effect.sync(() => void asked.push(`account ${account}`))),
      compactNow: () => Effect.suspend(() => (asked.push("shorter"), shortens.now)),
      message: (session, words) =>
        Effect.suspend(() => {
          if (fails.message) return Effect.fail(why)
          if (typeof words !== "string") found.set(session, new Map([...found.get(session) ?? [], ...words.map(({ id }) => [id, "heard"] as const)]))
          asked.push(typeof words === "string" ? words : words.map(({ text }) => text).join("\n\n---\n\n"))
          return Effect.void
        }),
      events: options.events ?? Stream.never
    })
  )
  const stores = Layer.mergeAll(layerStore, layerMachineStore)
  return {
    asked,
    said,
    info,
    found,
    fails,
    comesBack,
    meanwhile,
    open,
    busy,
    goals,
    tokens,
    jobs,
    shortens,
    guidance,
    folders,
    reviews,
    layer: Layer.merge(layerAdmissionAtRest, layerAccounts).pipe(Layer.provideMerge(layer), Layer.provideMerge(stores))
  }
}

export const arrives = (text: string, wakes: Wakes = "yes", other: { readonly address?: Address; readonly kind?: MessageKind; readonly from_address?: Address; readonly subject?: DatedId; readonly message?: Uuid } = {}) =>
  Effect.gen(function*() {
    const store = yield* Store
    const { path, sha256: hash } = yield* store.keepText(text)
    yield* store.transaction((tx) =>
      tx.insert("inbox", {
        message: Uuid.make(randomUUID()),
        address: cto,
        kind: "reply",
        subject: Slug.make("web"),
        from_address: Address.make("controller"),
        reply_to: null,
        wakes,
        state: "waiting",
        given_to: null,
        attempts: 0,
        body_path: path,
        body_sha256: hash,
        at: tx.at,
        ...other
      })
    )
  })

/** A turn of the session of an address ends, in the way that is said. */
export const turnEnds = (address: Address, end: EndOfTurn) =>
  Effect.gen(function*() {
    const store = yield* Store
    const row = yield* store.row("session", { address, state: { not: "ended" } })
    const event: SessionEvent = { session: row!.id, _tag: "TurnEnded", turn: 1, end, tokens: { in: 1, cached: 0, written: 0, out: 1 } }
    yield* keepEvent(event)
    yield* keepEvent({ session: row!.id, _tag: "Idle" })
  })

/** The change `dates`, as `open` leaves it. */
export const openChange = Effect.flatMap(Store, (store) =>
  store.transaction((tx) =>
    tx.insert("change", {
      name: dates,
      item: null,
      line: Line.make("web"),
      kind: "fix",
      writer,
      opened_base: commit,
      into: null,
      swarm: false,
      state: "open",
      touches: "unknown",
      opened_at: tx.at,
      ended_at: null
    })
  ))

/** As the controller says that a request is confirmed. */
export const announce = (subject: string) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) => tx.send({ kind: "request.confirmed", from: Address.make("controller"), to: cto, subject, body: { text: "Yes" } })))

export const outbox = (store: Store["Service"]) =>
  Effect.map(store.rows("outbox"), (rows) => rows.map(({ kind, subject }) => [kind, subject]).sort().reverse())

