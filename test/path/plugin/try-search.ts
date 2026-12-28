import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { accountReport } from "../../../src/core/accounts/report.ts"
import { keepEvent } from "../../../src/dsh/supervisor/fibers/turns.ts"
import { listen, tryInside } from "./seen.ts"

// One writer that searches the web, with the account and the model that the environment says.

const { MSTACK_TRY_ACCOUNT: account = "", MSTACK_TRY_EFFORT: effort = "medium", MSTACK_TRY_MODEL: model = "" } = process.env

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const { folder: project } = yield* Place
  const events = yield* listen
  const session = Uuid.make(randomUUID())
  const folder = join(project, ".mstack", "workspaces", "search")
  yield* (yield* Files).makeFolder(folder)
  yield* sessions.open({
    session,
    address: Address.make("writer/search"),
    role: "writer",
    change: ChangeName.make("search"),
    model,
    effort: effort as never,
    account: AccountId.make(account),
    folder,
    also_writes: [],
    brief: yield* store.keepText("You are `writer/search`. Do what the message says and nothing else.")
  })
  yield* store.transaction((tx) =>
    tx.insert("session", {
      id: session, address: Address.make("writer/search"), role: "writer", change: ChangeName.make("search"), account: AccountId.make(account), model,
      effort: effort as never, workspace: folder, wanted: "run", state: "idle", dsh_session: session, brief_path: null, brief_sha256: null,
      turn: 0, tokens: 0, last_seen_at: tx.at, end_reason: null
    }))
  yield* sessions.message(session, "Call the tool web_search once, with one query: the date of the last release of Node.js. Then answer with one line and one address. Call no other tool.")
  const { end } = (yield* events.until(session, "TurnEnded")).event
  yield* events.until(session, "Idle")
  // As the supervisor does, whose fibers are not here
  yield* Effect.forEach(events.uses, keepEvent, { discard: true })
  const cost = (yield* accountReport({ by: "role", waits: false })).find(({ model }) => model === null)?.usd ?? null
  return { end, cost }
}))
