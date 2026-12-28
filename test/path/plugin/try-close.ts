import { SessionId } from "@deepseek-ai/dsh-session"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { listen, tryInside } from "./seen.ts"

// What dsh still has of a session after mstack said that it is closed or stopped.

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
  const did = <A, E extends { readonly message: string }, R>(work: Effect.Effect<A, E, R>) =>
    Effect.map(Effect.result(work), (result) => result._tag === "Success" ? "it did it" : result.failure.message)
  const agentOf = ({ session }: SessionPlan) => dsh.agents.get(SessionId(session))
  const childrenOf = ({ session }: SessionPlan) => dsh.agents.list().filter(({ session: { header } }) => header.parentSession === SessionId(session)).length
  const endOf = Effect.fnUntraced(function*({ session }: SessionPlan) {
    return (yield* events.until(session, "TurnEnded")).event.end._tag
  })
  /** What mstack says of it, and what dsh has. */
  const left = Effect.fnUntraced(function*(plan: SessionPlan) {
    return { open: (yield* sessions.look(plan.session)) !== undefined, inDsh: agentOf(plan) !== undefined }
  })

  // ---- one that does not end
  const third = yield* planOf("third")
  const { create } = dsh.agents
  let fails = true
  dsh.agents.create = async (options) => {
    const handle = await create.call(dsh.agents, options)
    return { agent: handle.agent, dispose: () => {
      if (fails) throw new Error("on purpose")
      return handle.dispose()
    } }
  }
  yield* sessions.open(third)
  dsh.agents.create = create
  seen["one that does not end"] = [yield* did(sessions.close(third.session)), yield* left(third)]
  fails = false
  seen["and is closed again"] = [yield* did(sessions.close(third.session)), yield* left(third)]

  // ---- one with scouts at work
  const scouts = yield* planOf("scouts")
  yield* sessions.open(scouts)
  yield* sessions.message(scouts.session, "look")
  yield* endOf(scouts)
  seen["its scouts"] = childrenOf(scouts)
  yield* sessions.stop(scouts.session, "a test")
  seen["stopped with scouts"] = [childrenOf(scouts), (yield* sessions.look(scouts.session))?.idle]
  yield* sessions.message(scouts.session, "look again")
  const { before, event } = yield* events.until(scouts.session, "TurnEnded")
  seen["its next turn is the one that was asked for"] = [before.filter((tag) => tag === "TurnStarted").length, event.turn, childrenOf(scouts)]
  yield* sessions.close(scouts.session)
  seen["closed with scouts"] = [childrenOf(scouts), yield* left(scouts)]

  // ---- a message in the same instant as the stop, before it and after it
  for (const [name, order] of [["stopped and then told", ["stop", "message"]], ["told and then stopped", ["message", "stop"]]] as const) {
    const one = yield* planOf(order[0] === "stop" ? "told-after" : "told-before")
    yield* sessions.open(one)
    yield* sessions.message(one.session, "look")
    yield* endOf(one)
    const work = { stop: did(sessions.stop(one.session, "a test")), message: did(sessions.message(one.session, "go on")) }
    const answers = yield* Effect.all(order.map((what) => work[what]), { concurrency: "unbounded" })
    seen[name] = [answers, yield* endOf(one), childrenOf(one)]
    yield* sessions.close(one.session)
  }
  return seen
}))
