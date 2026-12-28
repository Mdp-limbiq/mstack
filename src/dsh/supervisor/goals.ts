import type { Agent } from "@deepseek-ai/dsh-agent"
import type { Context as Cordis } from "@deepseek-ai/cordis"
import { SessionId } from "@deepseek-ai/dsh-session"
import { Effect, Layer, PubSub, Stream, SubscriptionRef } from "effect"
import { Uuid } from "../../core/schema/ids.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Goals, HostBusy, NotOpen } from "../../core/services/host.ts"
import { ask, Dsh } from "../roles/dsh.ts"
import { AtWork } from "./at-work.ts"

/** How long a round waits for what the turn before it left to be known. Then it begins anyway: dsh counts the rounds too. */
const patience = "30 seconds"

const make = Effect.gen(function*() {
  const dsh = yield* Dsh
  const atWork = yield* AtWork
  const spent = yield* PubSub.unbounded<Uuid>()

  const agentOf = (session: Uuid) =>
    Effect.suspend(() => {
      const agent = dsh.agents.get(SessionId(session))
      return agent === undefined ? Effect.fail(new NotOpen({ session })) : Effect.succeed(agent)
    })

  /** The revision changes with each round, so it is read each time. */
  const drop = Effect.fnUntraced(function*(agent: Agent) {
    yield* ask("clearing a goal", () => {
      const now = dsh.goals.get(agent)
      if (now !== undefined) dsh.goals.clear(agent, { id: now.id, revision: now.revision })
    })
  })

  dsh.on("goal/changed", ({ agent }) => {
    const goal = dsh.goals.get(agent)
    if (goal?.phase === "blocked" && goal.blockedReason?.code === "round-limit") PubSub.publishUnsafe(spent, Uuid.make(agent.id))
  })

  /** Whether the goal is still there when what the last turn did is known. */
  const goesOn = (session: Uuid, turn: number) =>
    atWork.reached(session, turn).pipe(
      Effect.timeoutOrElse({ duration: patience, orElse: () => Effect.void }),
      Effect.andThen(SubscriptionRef.get(atWork.mode)),
      Effect.map((mode) => mode === "run" && atWork.goals.has(session))
    )

  // dsh starts the next round by itself, faster than the store says that the duty is done. No model is asked before this
  dsh.on("agent/pre-step", async ({ agent, messages, turn }, next) => {
    if (!messages.some(({ source }) => source.kind === "goal" && source.round > 0)) return next()
    const session = Uuid.make(agent.id)
    if (await Effect.runPromise(goesOn(session, turn))) return next()
    atWork.refused.add(session)
    return { kind: "reject" }
  })

  return Goals.of({
    create: Effect.fnUntraced(function*(session, { rounds, text }) {
      const agent = yield* agentOf(session)
      if (agent.status !== "idle") return yield* new HostBusy({ session })
      yield* drop(agent)
      yield* ask("a goal", () => void dsh.goals.create(agent, { objective: text, maxGoalRounds: rounds }))
    }),
    clear: (session) => Effect.flatMap(agentOf(session), drop),
    spent: Stream.fromPubSub(spent)
  })
})

/** The goals of dsh. A round of one that `AtWork` no longer has is refused before it asks anything of a model. */
export const layerGoals = Layer.effect(Goals, make)
