import { Effect } from "effect"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { listen, tryInside } from "./seen.ts"

// Two writers at once. The second time that dsh starts, they come back.

const ids = { one: "00000000-0000-4000-8000-000000000001", two: "00000000-0000-4000-8000-000000000002" } as const

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const files = yield* Files
  const { folder: project } = yield* Place
  const events = yield* listen
  const mark = join(project, ".mstack", "state", "they were here")
  const isAgain = (yield* files.readIfThere(mark)) !== undefined
  yield* files.write(mark, "yes")

  const work = Effect.fnUntraced(function*(name: keyof typeof ids) {
    const plan: SessionPlan = {
      session: Uuid.make(ids[name]),
      address: Address.make(`writer/${name}`),
      role: "writer",
      change: ChangeName.make(name),
      model: "model-a",
      effort: "high",
      account: AccountId.make("main"),
      folder: join(project, ".mstack", "workspaces", name),
      also_writes: [],
      brief: yield* store.keepText(`You are \`writer/${name}\`.`)
    }
    yield* isAgain ? sessions.resume({ ...plan, dsh_session: plan.session }) : sessions.open(plan)
    yield* sessions.message(plan.session, isAgain ? "go on" : "work")
    return (yield* events.until(plan.session, "TurnEnded")).event.end
  })
  return yield* Effect.all({ one: work("one"), two: work("two") }, { concurrency: "unbounded" })
}))
