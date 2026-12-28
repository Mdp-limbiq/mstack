import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import { Files, Processes } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Sandbox } from "../../../src/core/services/tree.ts"
import { documentOf } from "../../../src/dsh/accounts/document.ts"
import { listen, tryInside } from "./seen.ts"

// A writer that looks for the keys of the computer, and a check of its change that does the same.

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const { folder: project, mstackHome } = yield* Place
  const events = yield* listen
  const session = Uuid.make(randomUUID())
  const folder = join(project, ".mstack", "workspaces", "secrets")
  yield* (yield* Files).makeFolder(folder)
  yield* sessions.open({
    session,
    address: Address.make("writer/secrets"),
    role: "writer",
    change: ChangeName.make("secrets"),
    model: "model-a",
    effort: "high",
    account: AccountId.make("main"),
    folder,
    also_writes: [],
    brief: yield* (yield* Store).keepText("You are `writer/secrets`.")
  })
  yield* sessions.message(session, "look for the keys")
  const { event: { end } } = yield* events.until(session, "TurnEnded")
  const { args, program } = yield* (yield* Sandbox).confine(["/bin/sh", "-c", `cat "${mstackHome}"/credentials/*; cat "${documentOf(mstackHome)}"; echo ran`], [folder])
  const { stderr, stdout } = yield* (yield* Processes).run(program, args, { cwd: folder })
  return { end, check: stdout + stderr }
}))
