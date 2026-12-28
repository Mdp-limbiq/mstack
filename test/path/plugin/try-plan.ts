import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Slug, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { listen, tryInside } from "./seen.ts"

// One role of one project, with an account that signs in. The test runs two of these at once.

const { MSTACK_TRY_ACCOUNT: account = "plan-1", MSTACK_TRY_MODEL: model = "gpt-5.6-sol" } = process.env

/** A turn when the test says `first`, and another one when it says `second`. Gives how each one ended. */
export const twoTurns = Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const { folder: project } = yield* Place
  const events = yield* listen
  const say = (what: string) => store.transaction((tx) => tx.event({ actor: "try-host", kind: `session.${what}`, subject: "try-host", data: {} }))
  const heard = (what: string) => store.waitFor(store.row("event", { actor: Slug.make("test"), kind: `session.${what}` }))

  const session = Uuid.make(randomUUID())
  const folder = join(project, ".mstack", "workspaces", "plan")
  yield* (yield* Files).makeFolder(folder)
  // dsh asks for the account to know whether it has the model
  yield* say("opening")
  yield* sessions.open({
    session,
    address: Address.make("writer/plan"),
    role: "writer",
    change: ChangeName.make("plan"),
    model,
    effort: "medium",
    account: AccountId.make(account),
    folder,
    also_writes: [],
    brief: yield* store.keepText("You are `writer/plan`.")
  })
  yield* say("opened")
  const ends: Array<unknown> = []
  for (const turn of ["first", "second"]) {
    yield* heard(turn)
    yield* sessions.message(session, turn)
    yield* events.until(session, "TurnStarted")
    yield* say(`asked-${turn}`)
    ends.push((yield* events.until(session, "TurnEnded")).event.end)
    yield* events.until(session, "Idle")
    yield* say(`did-${turn}`)
  }
  return ends
})

export default tryInside(twoTurns)
