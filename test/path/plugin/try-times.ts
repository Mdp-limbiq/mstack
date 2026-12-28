import { SessionId } from "@deepseek-ai/dsh-session"
import type { Session } from "@deepseek-ai/dsh-session"
import type {} from "@deepseek-ai/dsh-session-stats/types"
import { Effect, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Slug, Uuid } from "../../../src/core/schema/ids.ts"
import type { TeamRole } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { keepEvent } from "../../../src/dsh/supervisor/fibers/turns.ts"
import { listen, tryInside } from "./seen.ts"

// A writer that is closed and resumed, and a reviewer that is closed in the middle of a turn: what `sessionStats` of dsh
// says of each one, for the test to compare with what mstack kept.

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const dsh = yield* Dsh
  const { folder: project } = yield* Place
  const events = yield* listen
  // What the supervisor does with them, that is not here
  yield* Effect.forkScoped(Stream.runForEach(sessions.events, (event) => event._tag === "Timed" ? keepEvent(event) : Effect.void))
  yield* Effect.yieldNow

  const begin = Effect.fnUntraced(function*(role: TeamRole) {
    const folder = join(project, ".mstack", "workspaces", role)
    yield* (yield* Files).makeFolder(folder)
    const brief = yield* store.keepText(`You are \`${role}/words-of-the-session\`.`)
    const plan = {
      session: Uuid.make(randomUUID()),
      address: Address.make(`${role}/words-of-the-session`),
      role,
      change: ChangeName.make("words-of-the-session"),
      model: "model-a",
      effort: "high",
      account: AccountId.make("main"),
      folder,
      also_writes: [],
      brief
    } satisfies SessionPlan
    const { address, also_writes: _, brief: __, folder: workspace, session, ...rest } = plan
    yield* store.transaction((tx) =>
      tx.insert("session", {
        ...rest, id: session, address, workspace, wanted: "run", state: "idle", dsh_session: session, brief_path: brief.path, brief_sha256: brief.sha256,
        turn: 0, tokens: 0, last_seen_at: null, end_reason: null
      }))
    yield* sessions.open(plan)
    return plan
  })
  const inDsh = (id: Uuid) => dsh.agents.get(SessionId(id))!.session
  const statsOf = (session: Session) => dsh.sessionProjections.getProjections(session, ["sessionStats"]).values.sessionStats
  const turnOf = Effect.fnUntraced(function*(session: Uuid, text: string) {
    yield* sessions.message(session, text)
    yield* events.until(session, "Idle")
  })

  const writer = yield* begin("writer")
  yield* turnOf(writer.session, "first")
  const before = statsOf(inDsh(writer.session))
  yield* sessions.close(writer.session)
  yield* sessions.resume({ ...writer, dsh_session: writer.session })
  const resumed = statsOf(inDsh(writer.session))
  yield* turnOf(writer.session, "second")

  const reviewer = yield* begin("reviewer")
  yield* sessions.message(reviewer.session, "first")
  // It ran its tool, and waits for the model
  yield* store.waitFor(store.row("event", { kind: "session.asked", subject: Slug.make("reviewer") }))
  const its = inDsh(reviewer.session)
  yield* sessions.close(reviewer.session)
  yield* events.until(reviewer.session, "Closed")
  // The last thing that is written
  yield* store.waitFor(store.row("session_time", { session: reviewer.session }))
  return { writer: { before, resumed, after: statsOf(inDsh(writer.session)) }, reviewer: statsOf(its) }
}))
