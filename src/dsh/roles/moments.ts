import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { ToolExecution } from "@deepseek-ai/dsh-tools"
import { Effect } from "effect"
import { Count } from "../../core/schema/ids.ts"
import { wordsIn } from "../../core/schema/records/record.ts"
import { Guidance } from "../../core/services/guidance.ts"
import { Store } from "../../core/services/store.ts"
import { messageOf } from "./message.ts"
import type { Open, OpenSessions } from "./open.ts"
import { denyJobOfNobody, listWithoutThem } from "./own-jobs.ts"

// What mstack does inside a turn: 15-hooks.md. A hook has no limit in dsh, and one that does not end leaves the agent
// stopped, so each one here has its own. When it passes, the moment is left out and the turn goes on.

export const longest = "2 seconds"

type Run = <A, E>(effect: Effect.Effect<A, E, Guidance | Store>) => Promise<A>

/** Undefined when it failed or was too late. That is written, and nobody waits until it is. */
const inTime = Effect.fnUntraced(function*<A, E extends { readonly message: string }, R>(
  moment: string,
  { plan: { address, session } }: Open,
  work: Effect.Effect<A, E, R>
) {
  const store = yield* Store
  const missed = (why: string) =>
    store.transaction((tx) => tx.event({ actor: address, kind: "session.moment-missed", subject: session, data: { moment, why } })).pipe(
      Effect.catch((error) => Effect.logError(`${address}: ${moment}: ${why}, and it was not written: ${error.message}`)),
      Effect.forkDetach,
      Effect.as(undefined)
    )
  return yield* work.pipe(
    Effect.timeoutOrElse({ duration: longest, orElse: () => missed(`it took more than ${longest}`) }),
    Effect.catch((error: E) => missed(error.message))
  )
})

/** What a hook adds is paid again on each request, so it is counted. The turn does not wait until it is written. */
const count = Effect.fnUntraced(function*({ plan: { address, session } }: Open, texts: ReadonlyArray<string>) {
  const store = yield* Store
  const words = Count.make(texts.reduce((sum, text) => sum + wordsIn(text), 0))
  yield* store.transaction((tx) => tx.event({ actor: address, kind: "session.words-added", subject: session, data: { session, words } })).pipe(
    Effect.catch((error) => Effect.logError(`${address}: ${words} words were added, and it was not written: ${error.message}`)),
    Effect.forkDetach
  )
})

// ---------------------------------------------------------------- before a tool

const mostScouts = 3

/** The subagents that a session has. */
export const scoutsOf = (dsh: Cordis, session: string) =>
  dsh.agents.list().filter(({ session: { header } }) => header.parentSession === session)

/** Several are asked for in one answer, and dsh starts them after it asked here for all: so the ones of a step are counted. */
const asked = new Map<string, number>()
const mayStart = (dsh: Cordis, session: string) => {
  const count = asked.get(session) ?? scoutsOf(dsh, session).length
  if (count < mostScouts) asked.set(session, count + 1)
  return count < mostScouts
}

const denial = (dsh: Cordis, open: OpenSessions, { agent, name }: Readonly<ToolExecution>): string | undefined =>
  agent !== undefined && open.has(agent.id) && name === "subagent" && !mayStart(dsh, agent.id)
    ? `You have ${mostScouts} subagents at work. Wait until one of them answers.`
    : undefined

// ---------------------------------------------------------------- after a compaction

/** What the message of a turn says of now. The brief is in the system part, and a compaction does not touch it. */
const now = Effect.fnUntraced(function*({ has, plan }: Open) {
  return (yield* (yield* Guidance).brief(plan.address, has)).turn
})

/** The listeners end with the plugin, as all that is registered in its context. */
export const listenToMoments = (dsh: Cordis, open: OpenSessions, run: Run) => {
  dsh.tools.guard((execution) => denyJobOfNobody(dsh, execution))
  dsh.on("tools/post-execute", async (execution, result, next) => {
    const decision = await next()
    const own = decision.kind === "accept" ? listWithoutThem(dsh, execution, result) : undefined
    if (own === undefined) return decision
    const { additionalContexts } = decision
    return { kind: "accept", value: own, ...(additionalContexts === undefined ? {} : { additionalContexts }) }
  })

  dsh.tools.guard((execution) => {
    const says = denial(dsh, open, execution)
    const one = execution.agent === undefined ? undefined : open.get(execution.agent.id)
    if (says !== undefined && one !== undefined) void run(count(one, [says]))
    return says
  })
  // One between turns needs nothing: the message that comes next says what is now
  const short = new Set<string>()
  dsh.on("session/event", (session, event) => {
    if (event.type === "compaction/end" && event.data.error === undefined && event.data.turn !== null) short.add(session.id)
    if (event.type !== "turn/end") return
    short.delete(session.id)
    asked.delete(session.id)
  })
  // dsh makes it short in this same event, so this one goes around it, and what is now enters with the request that follows
  dsh.on("agent/pre-step", async ({ agent }, next) => {
    asked.delete(agent.id)
    const decision = await next()
    const one = open.get(agent.id)
    if (!short.delete(agent.id) || one === undefined || decision.kind === "reject") return decision
    const text = await run(inTime("after-compaction", one, now(one)))
    if (text === undefined || text === "") return decision
    void run(count(one, [text]))
    return { ...decision, messages: [...decision.messages, messageOf(text)] }
  }, { prepend: true })
}
