import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { writers } from "./late.ts"
import { listen, tryInside } from "./seen.ts"

// Four writers of one dsh with one sign-in, all in a turn at once.

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const files = yield* Files
  const { folder: project } = yield* Place
  const events = yield* listen
  return yield* Effect.forEach(writers, Effect.fnUntraced(function*(name) {
    const session = Uuid.make(randomUUID())
    const folder = join(project, ".mstack", "workspaces", name)
    yield* files.makeFolder(folder)
    yield* sessions.open({
      session,
      address: Address.make(`writer/${name}`),
      role: "writer",
      change: ChangeName.make(name),
      model: "gpt-5.6-sol",
      effort: "medium",
      account: AccountId.make("plan-1"),
      folder,
      also_writes: [],
      brief: yield* store.keepText(`You are \`writer/${name}\`.`)
    })
    yield* sessions.message(session, "work")
    return (yield* events.until(session, "TurnEnded")).event.end
  }), { concurrency: "unbounded" })
}))
