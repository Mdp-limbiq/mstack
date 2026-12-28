import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { Agent, AgentHandle, AgentSetup } from "@deepseek-ai/dsh-agent"
import { ManualCompactionError } from "@deepseek-ai/dsh-compaction"
import { SessionId } from "@deepseek-ai/dsh-session"
import type { Session } from "@deepseek-ai/dsh-session"
import { Effect, Layer, PubSub, Stream } from "effect"
import { flagLacking, layerCapabilities, serversOf } from "../../core/capabilities/index.ts"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Effort, Time } from "../../core/schema/ids.ts"
import type { Uuid } from "../../core/schema/ids.ts"
import { Capabilities } from "../../core/services/capabilities.ts"
import { Guidance } from "../../core/services/guidance.ts"
import { HostBusy, NotOpen, Sessions } from "../../core/services/host.ts"
import type { OpenedSession, SessionEvent, SessionNow, SessionPlan } from "../../core/services/host.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { layerMachineStore } from "../../core/state/index.ts"
import { credentialsOf } from "../accounts/credentials.ts"
import { closeStrangers, endChild } from "./children.ts"
import { removeDevice, removeDevicesOf } from "./devices.ts"
import { ask, Dsh } from "./dsh.ts"
import { keepUsed, newSeen, readEvent, takeUsed } from "./events.ts"
import { keepAsked, keepFailure, layerInstalledDsh, leaveRooms, listenToTools, mount, needsOf, ServerFailed, serversFor, withRooms } from "./mcp.ts"
import type { Mounted } from "./mcp.ts"
import { findIn, messageOf, sayTogether, takeBack } from "./message.ts"
import { chooseModel, hasOf, toolsBefore } from "./model.ts"
import type { Chosen } from "./model.ts"
import { listenToMoments, scoutsOf } from "./moments.ts"
import type { Open, OpenSessions } from "./open.ts"
import type { Programs } from "./programs.ts"
import { markShell, shellMark, unmarkShell } from "./shell.ts"
import { timesOf } from "./times.ts"
import { toolsFor } from "./tools.ts"
import { isOwnSimulator, letGo } from "./uses.ts"

/** The jobs that the session itself left running. The ones of mstack have no owner. */
const hasJob = (dsh: Cordis, agent: Agent) =>
  dsh.jobs.list(agent.id).some(({ owner, status }) => owner === agent.id && (status === "running" || status === "stopping"))

/** All that is given to a session, besides what dsh has in its log. */
interface Given {
  readonly brief: string
  readonly writable: ReadonlyArray<string>
  /** What the project gives to its role and works. */
  readonly servers: ReadonlyArray<Mounted>
}

const make = Effect.gen(function*() {
  const dsh = yield* Dsh
  const store = yield* Store
  const files = yield* Files
  const { path: project } = yield* (yield* Place).project
  const services = yield* Effect.context<Capabilities | Files | Guidance | MachineStore | Place | Processes | Programs | Records | Stages | Store>()
  const run = Effect.runPromiseWith(services)
  const credentials = credentialsOf(dsh)
  const events = yield* PubSub.unbounded<SessionEvent>()
  const open: OpenSessions = new Map()
  const tell = (event: SessionEvent) => void PubSub.publishUnsafe(events, event)

  const tellTimes = (id: Uuid, session: Session) => {
    const times = timesOf(dsh, session)
    if (times !== undefined) tell({ session: id, _tag: "Timed", times })
  }

  const isIdle = ({ agent, plan: { session } }: Open) =>
    agent.status === "idle" && !hasJob(dsh, agent) && scoutsOf(dsh, session).length === 0
  /** Others may be waiting for it. */
  const release = ({ plan: { session }, servers }: Open) => {
    if (servers.some(({ slots }) => slots !== undefined)) void run(letGo(session).pipe(Effect.ignore({ log: "Warn" })))
  }
  const tellIfIdle = (id: string | undefined) => {
    const one = id === undefined ? undefined : open.get(id)
    if (one === undefined || !isIdle(one)) return
    release(one)
    tell({ session: one.plan.session, _tag: "Idle" })
  }

  // They end with the plugin, as all that is registered in its context
  dsh.on("session/event", (session, event) => {
    const one = open.get(session.id)
    if (one === undefined) return
    if (event.type === "turn/start") credentials.startsTurn(session.id)
    const said = readEvent(one.plan.session, one.seen, event, () => credentials.spentOf(session.id))
    if (said !== undefined) tell(said)
    if (event.type === "turn/end") takeUsed(one.plan.session, one.seen).forEach(tell)
    if (event.type === "turn/end") tellTimes(one.plan.session, session)
  })
  // Its id is the one of the session. One that is being closed is not in `open`, and what it used was spent all the same
  dsh.effect(() => credentials.whenUsed(({ purpose, session, ...now }) => {
    const said = keepUsed(session as Uuid, open.get(session)?.seen, purpose, now)
    if (said !== undefined) tell(said)
  }))
  dsh.on("agent/status", ({ agent }) => tellIfIdle(agent.id))
  dsh.on("agent/disposed", ({ agent }) => tellIfIdle(agent.session.header.parentSession))
  dsh.jobs.events.subscribe({ owners: "all" }, (event) => {
    if (event.type === "settled") tellIfIdle(event.job.owner)
  })
  listenToMoments(dsh, open, run)
  listenToTools(dsh, open, run)

  const failedFor = ({ address }: SessionPlan) => (error: { readonly message: string }) =>
    new Unavailable({ needs: `the session of ${address}`, says: error.message })

  const readGiven = Effect.fnUntraced(function*(plan: SessionPlan) {
    // dsh opens a session in a folder that is not there, and each of its commands fails
    if ((yield* files.info(yield* files.real(plan.folder)))?.kind !== "folder") {
      return yield* new Unavailable({ needs: plan.folder, says: "it is not a folder" })
    }
    return {
      brief: yield* store.readText(plan.brief),
      writable: yield* Effect.forEach(plan.also_writes, files.real),
      servers: yield* withRooms(yield* serversFor(plan.role), plan)
    } satisfies Given
  }, Effect.provideContext(services), (effect, plan) => Effect.mapError(effect, failedFor(plan)))

  /** None of it is in dsh's log, so a session that comes back is given all of it again. */
  const furnish = (plan: SessionPlan, { brief, servers, writable }: Given): AgentSetup => async (its, agent) => {
    dsh.permissionPresets.set(agent.session, "workspace-write")
    its.systemPrompt.section({ name: "mstack:brief", order: 0, text: () => brief, complete: true, interpolate: false })
    for (const tool of toolsFor(plan, (call, signal) => run(call, { signal }))) its.tools.register(tool)
    // The context of the agent has no `sandboxPolicy`: the one of the plugin registers, and the agent's end takes it away
    for (const folder of writable) its.effect(() => dsh.sandboxPolicy.registerWritableRoot(agent.session, folder))
    try {
      await mount(dsh, its, plan.session, servers, shellMark(plan.session))
    } catch (error) {
      if (error instanceof ServerFailed) await run(keepFailure(error))
      await run(leaveRooms(servers, plan.session))
      throw error
    }
  }

  /** From before its first request: with which account, and what its shell says of it. */
  const know = ({ account, address, session }: SessionPlan) => {
    credentials.use(session, account)
    markShell({ address, session }, project)
  }
  const forget = (session: Uuid) => {
    open.delete(session)
    credentials.forget(session)
    unmarkShell(session)
  }

  const changing = new Map<Uuid, Promise<void>>()
  /** A session is opened, closed or given another account by one at a time, also when who asked for it goes away. */
  const inTurn = <A>(session: Uuid, work: () => Promise<A>): Promise<A> => {
    const mine = (changing.get(session) ?? Promise.resolve()).then(work)
    const ended = mine.then(() => {}, () => {}).then(() => {
      if (changing.get(session) === ended) changing.delete(session)
    })
    changing.set(session, ended)
    return mine
  }
  /** One that is open already is refused before anything of it is touched: only what this call did is undone. */
  const opening = (plan: SessionPlan, work: () => Promise<OpenedSession>) =>
    ask(`the session of ${plan.address}`, () =>
      inTurn(plan.session, async () => {
        if (open.has(plan.session)) throw new Error("it is open already, and it goes on as it was")
        try {
          return await work()
        } catch (error) {
          forget(plan.session)
          throw error
        }
      }))

  const modelOf = ({ options: { model, provider, reasoningEffort } }: Chosen) => ({ model, provider, reasoningEffort })
  /** What dsh gave, that is not always what it was asked for. */
  const readBack = (plan: SessionPlan, { options, preset }: Chosen, agent: Agent) => {
    const has = agent.model.current()
    const mounted = dsh.agentPresets.composedPreset(agent.ctx)
    if (has?.provider === options.provider && has.model === plan.model && has.reasoningEffort === plan.effort && mounted === preset) return
    throw new Error(`it opened with ${has?.provider}/${has?.model}, effort ${has?.reasoningEffort} and preset ${mounted}, and that is not what was asked for`)
  }
  const toolsOf = (agent: Agent) => dsh.tools.getAll(agent).map(({ name }) => name)
  const openedOf = (plan: SessionPlan, id: string, has: Open["has"]): OpenedSession => ({ dsh_session: id, model: plan.model, effort: Effort.make(plan.effort), has })

  const begin = Effect.fnUntraced(function*(plan: SessionPlan, isAgain: boolean, start: (chosen: Chosen, setup: AgentSetup) => Promise<AgentHandle>) {
    const given = yield* readGiven(plan)
    return yield* opening(plan, async () => {
      const chosen = await chooseModel(dsh, plan)
      const setup: AgentSetup = async (its, agent) => {
        await dsh.agentPresets.mount(its, chosen.preset)
        await furnish(plan, given)(its, agent)
      }
      know(plan)
      const handle = await start(chosen, setup)
      const { agent } = handle
      try {
        // A model that was chosen in the session is in its log, and wins over the options
        if (isAgain) await agent.model.select(modelOf(chosen))
        readBack(plan, chosen, agent)
      } catch (error) {
        await handle.dispose()
        throw error
      }
      const tools = toolsOf(agent)
      const { servers } = given
      const has = hasOf(tools, chosen, needsOf(servers, tools))
      open.set(plan.session, { plan, agent, end: () => handle.dispose(), seen: newSeen(), has, servers })
      return openedOf(plan, agent.id, has)
    })
  })

  const get = (session: Uuid) =>
    Effect.suspend(() => {
      const one = open.get(session)
      return one === undefined ? Effect.fail(new NotOpen({ session })) : Effect.succeed(one)
    })
  const endScouts = (session: string) => Promise.all(scoutsOf(dsh, session).map((one) => endChild(dsh, one)))
  /** The end of a scout wakes who started it. Here it does not: what it says waits for the next message. */
  const stopScouts = async (agent: Agent) => {
    if (scoutsOf(dsh, agent.id).length === 0) return
    await agent.runMaintenance(async () => {
      await endScouts(agent.id)
      agent.cancel({ kind: "disposed" }, { keepInbox: true })
    })
  }
  const stopTurn = async (session: Uuid, why: string) => {
    while (true) {
      const its = open.get(session)?.agent
      if (its === undefined) return
      its.cancel({ kind: "hook", reason: why }, { keepInbox: true })
      await its.whenIdle()
      // The end of a scout may have begun another turn in this same instant
      if (its.status !== "idle") continue
      // Whoever stopped it says how it goes on, and it is not with what it had not read
      takeBack(its)
      return stopScouts(its)
    }
  }
  /** A message that is asked while its session is being stopped is given after it. */
  const stopping = new Map<Uuid, Promise<unknown>>()
  const stopNow = (session: Uuid, why: string) => {
    const mine = stopTurn(session, why)
    const all = Promise.allSettled([stopping.get(session), mine]).then(() => {
      if (stopping.get(session) === all) stopping.delete(session)
    })
    stopping.set(session, all)
    return mine
  }
  const agentOf = (session: Uuid) => Effect.map(get(session), ({ agent }) => agent)

  closeStrangers(dsh)

  const nowOf = (one: Open): SessionNow => {
    const { agent, plan, seen } = one
    return {
      session: plan.session,
      idle: isIdle(one),
      tokens: dsh.tokenMeter.measure(agent.session).totalTokens,
      last_event_at: Time.make(new Date(seen.lastEventAt).toISOString()),
      tool_running: seen.toolsRunning > 0
    }
  }

  return Sessions.of({
    has: Effect.fnUntraced(function*(plan) {
      const who = `what a ${plan.role} has with ${plan.model}`
      const servers = yield* serversFor(plan.role).pipe(Effect.mapError(({ message }) => new Unavailable({ needs: who, says: message })))
      const has = yield* ask(who, async () => {
        const chosen = await chooseModel(dsh, plan)
        return hasOf(await toolsBefore(dsh, chosen, plan.account), chosen, servers.map(({ need }) => need))
      })
      yield* keepAsked(plan, has).pipe(Effect.andThen(lookForLacking), Effect.ignore({ log: "Warn" }))
      return has
    }, Effect.provideContext(services)),
    open: (plan) =>
      begin(plan, false, ({ options, preset }, setup) =>
        dsh.agents.create({
          sessionId: SessionId(plan.session),
          meta: { cwd: plan.folder, agentPreset: preset },
          agentOptions: options,
          setup
        })),
    resume: (plan) =>
      begin(plan, true, ({ options }, setup) =>
        dsh.agents.resume({ resumeSessionId: SessionId(plan.dsh_session), agentOptions: options, setup })),
    // A message that is sent after `turn/end` and before the agent is idle stays in its inbox and starts no turn
    message: (session, said) =>
      Effect.flatMap(get(session), ({ agent }) =>
        ask("a message", async () => {
          do {
            await stopping.get(session)
            await agent.whenIdle()
          } while (stopping.has(session))
          // It may have been closed while this waited, and an agent that ended takes a message and says nothing
          const now = open.get(session)
          if (now === undefined) throw new Error("the session was closed before its turn")
          const all = typeof said === "string" ? [said] : said
          sayTogether(now.agent, all)
        })),
    steer: (session, said) => Effect.flatMap(agentOf(session), (agent) => ask("a message in the turn", () => agent.steer(messageOf(said)))),
    find: (session, messages) => Effect.map(agentOf(session), (agent) => findIn(agent, messages)),
    forget: (session) => Effect.map(agentOf(session), takeBack),
    stop: (session, why) => Effect.andThen(get(session), ask("stopping a turn", () => stopNow(session, why))),
    close: (session) =>
      ask(`closing the session of ${open.get(session)?.plan.address ?? session}`, () =>
        inTurn(session, async () => {
          const one = open.get(session)
          if (one === undefined) return
          const its = one.agent.session
          // Taken out first: what happens while it ends is of nobody
          open.delete(session)
          try {
            await one.end()
            // dsh leaves them at work with nobody to answer to
            await endScouts(session)
            await run(letGo(session))
            await run(leaveRooms(one.servers, session))
            if (one.servers.some(isOwnSimulator)) await run(removeDevice(session))
          } catch (error) {
            // One that dsh still has can be looked at, and closed again
            if (dsh.agents.get(SessionId(session)) !== undefined) open.set(session, one)
            else {
              forget(session)
              takeUsed(session, one.seen).forEach(tell)
            }
            throw error
          }
          forget(session)
          takeUsed(session, one.seen).forEach(tell)
          // The turn that it was in ended with it
          tellTimes(session, its)
          tell({ session, _tag: "Closed", why: "mstack closed it" })
        })),
    useAccount: (session, account) =>
      Effect.andThen(get(session), ask("another account", () =>
        inTurn(session, async () => {
          const one = open.get(session)
          if (one === undefined) throw new Error("the session was closed before it changed")
          const plan = { ...one.plan, account }
          const agent = one.agent
          const chosen = await chooseModel(dsh, plan)
          if (dsh.agentPresets.composedPreset(agent.ctx) !== chosen.preset) {
            throw new Error(`${plan.model} has another window, or another price of its cache, with ${account}: the session has to be closed and resumed`)
          }
          if (agent.model.current()?.provider !== chosen.options.provider) await agent.model.select(modelOf(chosen))
          credentials.use(session, account)
          open.set(session, { ...one, plan })
        }))),
    compactNow: (session) =>
      Effect.flatMap(agentOf(session), (agent) =>
        Effect.gen(function*() {
          const engine = dsh.agentPresets.serviceFor(agent, "compaction")
          if (engine === undefined) return yield* new Unavailable({ needs: "dsh: a compaction", says: `the preset of ${agent.id} has none` })
          const result = yield* Effect.tryPromise({
            try: (signal) => engine.compactNow(agent, signal),
            catch: (error) =>
              error instanceof ManualCompactionError && error.code === "busy"
                ? new HostBusy({ session })
                : new Unavailable({ needs: "dsh: a compaction", says: String(error) })
          })
          return result === null ? "nothing" as const : "done" as const
        })),
    look: (session) => Effect.sync(() => {
      const one = open.get(session)
      return one === undefined ? undefined : nowOf(one)
    }),
    all: Effect.sync(() => [...open.values()].map(nowOf)),
    events: Stream.fromPubSub(events)
  })
})

const lookForLacking = Effect.gen(function*() {
  yield* flagLacking(yield* (yield* Capabilities).known)
})

/** No session of this project is open yet. */
const removeLeftDevices = Effect.gen(function*() {
  const { capabilities } = (yield* (yield* Records).get("project")).value.header
  if (!serversOf(capabilities).some(isOwnSimulator)) return
  const ours = new Set<string>((yield* (yield* Store).rows("session")).map(({ id }) => id))
  yield* removeDevicesOf((session) => ours.has(session))
})

/**
 * From when dsh starts: whoever is missing something to look at the product is known before the first session, and what a
 * killed dsh left behind is taken away. It fails alone: with no browser the team goes on.
 */
const atStart = Layer.effectDiscard(Effect.gen(function*() {
  yield* Effect.forkScoped(Effect.all([lookForLacking, removeLeftDevices], { concurrency: 2, mode: "result" }).pipe(
    Effect.flatMap((all) => Effect.forEach(all, (one) => Effect.ignore(Effect.fromResult(one), { log: "Warn" })))
  ))
}))

/** The agents of dsh, one for each session. */
export const layerSessions = Layer.merge(Layer.effect(Sessions, make), atStart).pipe(
  Layer.provide(layerCapabilities),
  Layer.provide(layerInstalledDsh),
  Layer.provide(layerMachineStore)
)
