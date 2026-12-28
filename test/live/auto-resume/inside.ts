import type { SessionAutoResumeView } from "@deepseek-ai/dsh-session-auto-resume"
import { SessionId } from "@deepseek-ai/dsh-session"
import { Effect, Exit } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { credentialsOf } from "../../../src/dsh/accounts/credentials.ts"
import { ask, Dsh } from "../../../src/dsh/roles/dsh.ts"
import { tryInside } from "../../path/plugin/seen.ts"

// What runs inside dsh, in the place of the fibers of the supervisor: the sessions are the ones of mstack, and nobody
// gives work but this.

export type Step = keyof typeof steps

const planPath = Effect.map(Place, ({ folder }) => join(folder, ".mstack", "state", "plan.json"))
const planOf = Effect.gen(function*() {
  return JSON.parse(yield* (yield* Files).read(yield* planPath)) as SessionPlan
})

const begin = Effect.gen(function*() {
  const files = yield* Files
  const folder = join((yield* Place).folder, ".mstack", "workspaces", "cut")
  yield* files.makeFolder(folder)
  const plan = {
    session: Uuid.make(randomUUID()),
    address: Address.make("writer/cut"),
    role: "writer",
    change: ChangeName.make("cut"),
    model: "model-a",
    effort: "high",
    account: AccountId.make("main"),
    folder,
    also_writes: [],
    brief: yield* (yield* Store).keepText("You are `writer/cut`.")
  } satisfies SessionPlan
  yield* files.write(yield* planPath, JSON.stringify(plan))
  const sessions = yield* Sessions
  yield* sessions.open(plan)
  yield* sessions.message(plan.session, "THE WORK")
  return yield* Effect.never
})

/** The turn takes its message out of the inbox, and does not get to write it in the conversation. */
const beginAndStay = Effect.gen(function*() {
  const dsh = yield* Dsh
  const store = yield* Store
  dsh.on("agent/pre-step", async () => {
    await Effect.runPromise(store.transaction((tx) => tx.event({ actor: "test", kind: "session.asked", subject: "cut", data: {} })))
    return new Promise(() => {})
  })
  return yield* begin
})

const why = <A, E extends { readonly message: string }, R>(work: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(work), (exit) => {
    if (Exit.isSuccess(exit)) return "it did it"
    const [reason] = exit.cause.reasons
    return reason?._tag === "Fail" ? reason.error.message : String(reason)
  })

/** The package, once it looked at what was marked. */
const auto = Effect.gen(function*() {
  const dsh = yield* Dsh
  yield* ask("the end of its loading", () => dsh.loader.await())
  const its = dsh.get("sessionAutoResume")
  if (its === undefined) return yield* Effect.die(new Error("sessionAutoResume is not there"))
  const viewWhere = (is: (view: SessionAutoResumeView) => boolean) =>
    Effect.promise(async (signal) => {
      for await (const view of its.watch(signal)) if (is(view)) return view
      throw new Error("the view of the package ended")
    })
  return { decide: its.decide.bind(its), viewWhere }
})

const said = ({ items, previousRun }: SessionAutoResumeView) => ({ previousRun, items: items.map(({ error, status }) => error === undefined ? status : `${status}: ${error}`) })
const isSettled = ({ items }: SessionAutoResumeView) => items.length > 0 && items.every(({ status }) => status === "resumed" || status === "failed")

/** What dsh says at the start of each session. */
const own: ReadonlySet<string> = new Set(["runtime-context", "skill-catalog"])

/** What the model would be given now, by who said it. */
const conversationOf = Effect.fnUntraced(function*(id: string) {
  const agent = (yield* Dsh).agents.get(SessionId(id))
  if (agent === undefined) return undefined
  yield* Effect.promise(() => agent.whenIdle())
  return agent.session.deriveMessages().flatMap((one) =>
    one.role !== "user" || own.has(one.source.kind) ? [] : [`${one.source.kind}: ${one.content.flatMap((part) => part.type === "text" ? [part.text] : []).join(" ").slice(0, 40)}`])
})

/**
 * What mstack can do for it with no change in dsh: its account before it asks, and its prompt when dsh says that the
 * agent is there. `policy` is the one of its files and commands.
 */
const listened = (givesPrompt: boolean) =>
  Effect.gen(function*() {
    const { account, brief, session } = yield* planOf
    const dsh = yield* Dsh
    const text = yield* (yield* Store).readText(brief)
    const { decide, viewWhere } = yield* auto
    yield* viewWhere(({ items }) => items.length > 0)
    credentialsOf(dsh).use(session, account)
    dsh.on("agent/created", async ({ agent }) => {
      if (givesPrompt) agent.ctx.systemPrompt.section({ name: "mstack:brief", order: 0, text: () => text, complete: true, interpolate: false })
    })
    decide({ resume: [SessionId(session)], dismiss: [] })
    const view = yield* viewWhere(isSettled)
    const heard = yield* conversationOf(session)
    const agent = dsh.agents.get(SessionId(session))
    return { ...said(view), heard, policy: agent === undefined ? null : dsh.permissionPresets.current(agent.session), knows: (yield* (yield* Sessions).look(session)) !== undefined }
  })

const steps = {
  /** Which services there are. */
  look: Effect.gen(function*() {
    const dsh = yield* Dsh
    yield* ask("the end of its loading", () => dsh.loader.await())
    const names = ["typert", "typertGateway", "remoteAccess", "storageDomain", "sessionQuery", "workspaceRegistry", "connection", "fileUploads", "sessionController", "webServer", "sessionAutoResume"]
    return names.filter((name) => dsh.get(name) !== undefined)
  }),
  begin,
  beginAndStay,
  /** Nothing of mstack does anything until the package ended. Then mstack asks for the same session. */
  after: Effect.gen(function*() {
    const { session, ...plan } = yield* planOf
    const view = yield* (yield* auto).viewWhere(isSettled)
    const heard = yield* conversationOf(session)
    const knows = (yield* (yield* Sessions).look(session)) !== undefined
    return { ...said(view), heard, knows, resume: yield* why((yield* Sessions).resume({ ...plan, session, dsh_session: session })) }
  }),
  /** With what the package brings, or when it is told to ask. */
  waits: Effect.gen(function*() {
    const { session } = yield* planOf
    const view = yield* (yield* auto).viewWhere(({ items }) => items.length > 0)
    return { ...said(view), isThere: (yield* Dsh).agents.get(SessionId(session)) !== undefined }
  }),
  /** The package asks, and mstack resumes and gives its message: what is left for the package to do. */
  mstackGoesFirst: Effect.gen(function*() {
    const { session, ...plan } = yield* planOf
    const sessions = yield* Sessions
    const { viewWhere } = yield* auto
    const before = yield* viewWhere(({ items }) => items.length > 0)
    yield* sessions.resume({ ...plan, session, dsh_session: session })
    yield* sessions.message(session, "THE WORK, AGAIN")
    const after = yield* viewWhere(({ items }) => items.length === 0)
    return { before: said(before).items, after: said(after).items, heard: yield* conversationOf(session) }
  }),
  /** mstack resumes, the package is told to go on, and then mstack gives what the session had. */
  both: Effect.gen(function*() {
    const { session, ...plan } = yield* planOf
    const sessions = yield* Sessions
    const { decide, viewWhere } = yield* auto
    yield* viewWhere(({ items }) => items.length > 0)
    yield* sessions.resume({ ...plan, session, dsh_session: session })
    decide({ resume: [SessionId(session)], dismiss: [] })
    const view = yield* viewWhere(isSettled)
    yield* sessions.message(session, "THE WORK, AGAIN")
    return { ...said(view), heard: yield* conversationOf(session) }
  }),
  withAccount: listened(false),
  withPrompt: listened(true)
}

export default tryInside(Effect.suspend(() => steps[process.env["TRIAL_STEP"] as Step] as Effect.Effect<unknown, never, never>))
