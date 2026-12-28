import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Effort, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Dsh } from "../../../src/dsh/roles/dsh.ts"
import { listen, tryInside } from "./seen.ts"

// A session of twenty calls, closed and resumed, and what each of its requests read from the cache.

const calls = 20
const { MSTACK_TRY_ACCOUNT: account = "main", MSTACK_TRY_EFFORT: effort = "medium", MSTACK_TRY_MODEL: model = "model-a" } = process.env

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const dsh = yield* Dsh
  const { folder: project } = yield* Place
  const events = yield* listen
  const folder = join(project, ".mstack", "workspaces", "cache")
  yield* (yield* Files).makeFolder(folder)
  const plan: SessionPlan = {
    session: Uuid.make(randomUUID()),
    address: Address.make("writer/cache"),
    role: "writer",
    change: ChangeName.make("cache"),
    model,
    effort: Effort.make(effort as Effort),
    account: AccountId.make(account),
    folder,
    also_writes: [],
    brief: yield* store.keepText("You are `writer/cache`. You do exactly what the message says, with one tool call in each answer, and nothing else.")
  }
  const requests: Array<{ turn: number; fresh: number; cached: number; written: number; output: number }> = []
  let turn = 0
  dsh.on("session/event", (session, event) => {
    if (String(session.id) !== plan.session) return
    if (event.type === "turn/start") turn = event.data.turn
    if (event.type !== "assistant/message" || event.data.usage === undefined) return
    const { cacheReadTokens = 0, cacheWriteTokens = 0, inputTokens, outputTokens } = event.data.usage
    requests.push({ turn, fresh: inputTokens, cached: cacheReadTokens, written: cacheWriteTokens, output: outputTokens })
  })
  const turnOf = Effect.fnUntraced(function*(text: string) {
    yield* sessions.message(plan.session, text)
    const { event } = yield* events.until(plan.session, "TurnEnded")
    yield* events.until(plan.session, "Idle")
    return event.end
  })
  const opened = yield* sessions.open(plan)
  const first = yield* turnOf(`Run these ${calls} commands with \`bash\`, one in each answer and in this order: echo 1, echo 2, and so on until echo ${calls}. Then say "done".`)
  yield* sessions.close(plan.session)
  yield* sessions.resume({ ...plan, dsh_session: opened.dsh_session })
  const resumed = yield* turnOf("Run `echo again` with `bash`, and then say \"done\".")
  return { model: opened.model, ends: [first, resumed], requests }
}))
