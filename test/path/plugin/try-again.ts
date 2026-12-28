import { SessionId } from "@deepseek-ai/dsh-session"
import { ReasoningEffortId } from "@deepseek-ai/dsh-llm"
import type { Agent } from "@deepseek-ai/dsh-agent"
import { Effect, Exit } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Slug, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { listen, tryInside } from "./seen.ts"

// What a session is after somebody asks for it twice, and one that dsh opens with something else than what was asked for.

const why = <A, E extends { readonly message: string }, R>(work: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(work), (exit) => {
    if (Exit.isSuccess(exit)) return "it did it"
    const [reason] = exit.cause.reasons
    return reason?._tag === "Fail" ? reason.error.message : String(reason)
  })

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const files = yield* Files
  const dsh = yield* Dsh
  const { folder: project } = yield* Place
  const events = yield* listen
  const seen: Record<string, unknown> = {}

  const planOf = Effect.fnUntraced(function*(change: string) {
    const folder = join(project, ".mstack", "workspaces", change)
    yield* files.makeFolder(folder)
    return {
      session: Uuid.make(randomUUID()),
      address: Address.make(`writer/${change}`),
      role: "writer",
      change: ChangeName.make(change),
      model: "model-a",
      effort: "high",
      account: AccountId.make("main"),
      folder,
      also_writes: [],
      brief: yield* store.keepText(`You are \`writer/${change}\`.`)
    } satisfies SessionPlan
  })
  const again = (plan: SessionPlan) => sessions.resume({ ...plan, dsh_session: plan.session })
  const isOpen = ({ session }: SessionPlan) => Effect.map(sessions.look(session), (now) => now !== undefined)
  const turnOf = Effect.fnUntraced(function*({ session }: SessionPlan, text: string) {
    yield* sessions.message(session, text)
    const { event: { end } } = yield* events.until(session, "TurnEnded")
    yield* events.until(session, "Idle")
    return end._tag
  })

  // ---- one that is open
  const one = yield* planOf("one")
  yield* sessions.open(one)
  seen["open twice"] = yield* why(sessions.open(one))
  seen["resume what is open"] = yield* why(again(one))
  seen["it is still open"] = yield* isOpen(one)
  seen["its turn"] = yield* turnOf(one, "first")

  yield* sessions.message(one.session, "second")
  yield* store.waitFor(store.row("event", { actor: Slug.make("test"), kind: "session.asked" }))
  seen["resume in its turn"] = yield* why(again(one))
  yield* store.transaction((tx) => tx.event({ actor: "try-again", kind: "session.refused", subject: "one", data: {} }))
  seen["the turn that was running"] = (yield* events.until(one.session, "TurnEnded")).event.end._tag

  yield* events.until(one.session, "Idle")

  // ---- its account changes while the one of before is answering that it ended
  yield* sessions.message(one.session, "moved")
  yield* store.waitFor(store.row("event", { actor: Slug.make("test"), kind: "session.moving" }))
  yield* sessions.useAccount(one.session, AccountId.make("second"))
  yield* store.transaction((tx) => tx.event({ actor: "try-again", kind: "session.moved", subject: "one", data: {} }))
  seen["on the account that it has now"] = (yield* events.until(one.session, "TurnEnded")).event.end
  yield* events.until(one.session, "Idle")

  // ---- two at the same time
  const both = yield* planOf("both")
  // The first one that dsh opens waits until the two were let in: what is opened meanwhile is not known to be open yet
  const inside = Promise.withResolvers<void>()
  let left = 2
  // Each one reads its brief once before dsh opens it
  const { readText } = store
  Object.assign(store, {
    readText: ((text) => Effect.ensuring(readText(text), Effect.sync(() => void (--left === 0 && setImmediate(inside.resolve))))) satisfies typeof readText
  })
  const forget = dsh.on("agent/created", async () => void await inside.promise)
  seen["two at once"] = (yield* Effect.all([why(sessions.open(both)), why(sessions.open(both))], { concurrency: "unbounded" })).sort()
  forget()
  Object.assign(store, { readText })
  seen["the one that opened"] = yield* turnOf(both, "first")

  yield* Effect.all([why(sessions.useAccount(both.session, AccountId.make("second"))), sessions.close(both.session)], { concurrency: "unbounded" })
  seen["closed while its account changed"] = yield* isOpen(both)
  yield* again(both)
  // Whoever comes first, it is one or the other, and what is open works
  yield* Effect.all([sessions.close(both.session), why(again(both))], { concurrency: "unbounded" })
  if (!(yield* isOpen(both))) yield* again(both)
  seen["closed and resumed at once"] = yield* turnOf(both, "second")

  // ---- it comes back as it is asked for now, and not as its log says
  yield* sessions.close(one.session)
  const { effort, model } = yield* again({ ...one, model: "model-b", effort: "low" })
  seen["resumed with another model"] = [model, effort]
  yield* turnOf(one, "third")

  // ---- dsh opens it with something else
  let change: ((agent: Agent) => unknown) | undefined
  dsh.on("agent/created", async ({ agent }) => void await change?.(agent))
  const select = (model: string, effort: string) => (agent: Agent) =>
    agent.model.select({ provider: agent.model.current()!.provider, model, reasoningEffort: ReasoningEffortId(effort) })
  const changes = {
    model: select("model-b", "high"),
    effort: select("model-a", "low"),
    preset: (agent: Agent) => dsh.agentPresets.mount(agent.ctx, "scout-200000")
  }
  for (const [what, make] of Object.entries(changes)) {
    const plan = yield* planOf(`another-${what}`)
    change = make
    const reason = yield* why(sessions.open(plan))
    change = undefined
    seen[`with another ${what}`] = [reason, yield* isOpen(plan), dsh.agents.get(SessionId(plan.session)) !== undefined]
  }

  // ---- it comes back, and does not take its model
  yield* sessions.close(one.session)
  change = (agent) => void (agent.model.select = () => { throw new Error("on purpose") })
  const reason = yield* why(again(one))
  change = undefined
  seen["resumed with no model"] = [reason, yield* isOpen(one), dsh.agents.get(SessionId(one.session)) !== undefined]
  seen["and then it comes back"] = yield* why(again(one))

  // ---- with nowhere to work
  const nowhere = yield* planOf("nowhere")
  yield* files.write(join(project, "a file"), "x")
  for (const folder of ["not there", "a file"]) {
    const plan = { ...nowhere, folder: join(project, folder) }
    seen[`in ${folder}`] = [yield* why(sessions.open(plan)), yield* isOpen(plan)]
  }
  seen["and then in its folder"] = yield* why(sessions.open(nowhere))
  return seen
}))
