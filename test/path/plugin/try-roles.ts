import { Effect } from "effect"
import { SessionId } from "@deepseek-ai/dsh-session"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import { Jobs, Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { listen, tryInside } from "./seen.ts"

// What a role has around it in dsh: its tools, its shell, the five moments, and its scouts.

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
  const turnOf = Effect.fnUntraced(function*(session: Uuid, text: string, last: "Idle" | "TurnEnded" = "Idle") {
    yield* sessions.message(session, text)
    const { before, event } = yield* events.until(session, "TurnEnded")
    const { end } = event
    if (last === "Idle") yield* events.until(session, "Idle")
    return { end, before: before.filter((tag) => tag !== "Idle" && tag !== "Closed") }
  })
  const reasonOf = (work: () => Promise<unknown>) =>
    Effect.promise(() => work().then(() => "it did it", (error: unknown) => error instanceof Error ? error.message : String(error)))

  const alone = yield* planOf("alone")
  seen["it will have"] = [...yield* sessions.has(alone)].sort()
  seen["with a model that is not there"] = yield* Effect.map(Effect.flip(sessions.has({ ...alone, model: "model-z" })), ({ says }) => says)
  const { has } = yield* sessions.open(alone)
  seen["it has"] = [...has].sort()
  yield* sessions.message(alone.session, "work")
  const first = yield* events.until(alone.session, "TurnEnded")
  seen["alone"] = { end: first.event.end, before: first.before }
  // The answer of its scout is a turn that nobody asked for, and only after it nothing of it runs
  const second = yield* events.until(alone.session, "TurnEnded")
  seen["with what its scout found"] = { end: second.event.end, before: second.before.filter((tag) => tag !== "Idle") }
  yield* events.until(alone.session, "Idle")
  seen["a full conversation"] = yield* turnOf(alone.session, `a lot: ${"many words ".repeat(8_000)}`)
  seen["slower"] = yield* turnOf(alone.session, "slower")
  seen["spent"] = yield* turnOf(alone.session, "spent")

  const purposes = events.uses.map((one) => one._tag === "TurnEnded" ? "turn" : one.purpose)
  seen["what it used"] = [...new Set(purposes)].sort()
  seen["the tokens of its scout and of its summary"] = events.uses.flatMap((one) => one._tag === "Used" ? [one.tokens.in > 0 && one.tokens.out > 0] : [])

  // Whoever is not of mstack
  seen["with no preset"] = yield* reasonOf(() => dsh.agents.create({ sessionId: SessionId(randomUUID()), meta: { cwd: alone.folder } }))
  const parent = dsh.agents.get(SessionId(alone.session))!
  const child = (agentPreset?: string) => () =>
    dsh.subagents.startActivation({
      provider: "spawn",
      label: "a stranger",
      delivery: "caller",
      parent,
      signal: new AbortController().signal,
      prompt: [{ type: "text", text: "hello" }],
      ...(agentPreset === undefined ? {} : { agentPreset })
    })
  seen["a child as its parent"] = yield* reasonOf(child())
  seen["a child as a reviewer"] = yield* reasonOf(child("reviewer-200000"))

  const many = yield* planOf("many")
  yield* sessions.open(many)
  seen["many scouts"] = yield* turnOf(many.session, "look everywhere", "TurnEnded")
  seen["idle with scouts at work"] = (yield* sessions.look(many.session))?.idle
  yield* sessions.close(many.session)

  // More than the ten that dsh allows by itself. A role sees none of them
  const jobs = yield* Jobs
  const ours = yield* Effect.forEach(Array.from({ length: 12 }, (_, at) => at), (at) => jobs.start(`check ${at}`, Effect.never))
  const looks = yield* planOf("looks")
  yield* sessions.open(looks)
  seen["one that looks for them"] = yield* turnOf(looks.session, `job ${ours[0]!.id}`, "TurnEnded")
  yield* sessions.close(looks.session)
  seen["the jobs of mstack"] = (yield* jobs.running).length
  yield* Effect.forEach(ours, ({ id }) => jobs.stop(id), { discard: true })

  return seen
}))
