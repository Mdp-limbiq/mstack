import { Effect, Schedule } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Slug, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { listen, tryInside } from "./seen.ts"

// A writer for each account, that starts when the test says `work` with its name. It may not be open yet.

const accounts = (process.env["MSTACK_TRY_ACCOUNTS"] ?? "").split(" ")

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const files = yield* Files
  const { folder: project } = yield* Place
  const events = yield* listen
  yield* Effect.forEach(accounts, Effect.fnUntraced(function*(name) {
    yield* store.waitFor(store.row("event", { actor: Slug.make("test"), kind: "session.work", subject: name }))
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
      account: AccountId.make(name),
      folder,
      also_writes: [],
      brief: yield* store.keepText(`You are \`writer/${name}\`.`)
      // As the supervisor does: a renewal that came to its limit is asked for again
    }).pipe(Effect.retry({ while: ({ _tag }) => _tag === "Unavailable", schedule: Schedule.spaced("100 millis") }))
    yield* sessions.message(session, "work")
    const { event: { end } } = yield* events.until(session, "TurnEnded")
    yield* store.transaction((tx) => tx.event({ actor: "try-host", kind: "session.worked", subject: name, data: { end: end._tag } }))
  }), { concurrency: "unbounded", discard: true })
}))
