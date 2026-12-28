import { Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { layerAdmissionOver } from "../../../src/core/admission/index.ts"
import { reviewerOf } from "../../../src/core/serve/sides.ts"
import { serveProducts } from "../../../src/core/serve/watch.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, Commit, Effort, Text, Uuid } from "../../../src/core/schema/ids.ts"
import type { ChangeRow } from "../../../src/core/schema/tables/index.ts"
import { fiber } from "../../../src/core/services/fiber.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import { Git } from "../../../src/core/services/platform.ts"
import { Store } from "../../../src/core/services/store.ts"
import { Workspaces } from "../../../src/core/services/workspaces.ts"
import { Place } from "../../../src/core/program/place.ts"
import type { Host } from "../../../src/dsh/supervisor/host.ts"
import { layerPorts } from "../../../src/programs/serve/ports.ts"
import { layerPlatform } from "../../support/platform.ts"

// The fiber of the products, in a computer that always has memory, with a reviewer for each change that is open.

const openReviewer = Effect.fnUntraced(function*({ name, opened_base }: ChangeRow) {
  const store = yield* Store
  const sessions = yield* Sessions
  const { folder: project } = yield* Place
  const commit = yield* (yield* Git).resolve(project, `refs/mstack/changes/${name}`)
  const address = Address.make(reviewerOf(name))
  const folder = yield* (yield* Workspaces).makeForReview(address, { base: opened_base, branch: Commit.make(commit!) })
  const session = Uuid.make(randomUUID())
  const own = { address, role: "reviewer", change: name, account: AccountId.make("main"), model: Text.make("model-a"), effort: Effort.make("high") } as const
  const brief = yield* store.keepText(`You are \`${address}\`.`)
  yield* store.transaction((tx) =>
    tx.insert("session", {
      ...own,
      id: session,
      workspace: folder,
      wanted: "run",
      state: "busy",
      dsh_session: session,
      brief_path: brief.path,
      brief_sha256: brief.sha256,
      turn: 1,
      tokens: 0,
      last_seen_at: tx.at,
      end_reason: null
    })
  )
  yield* sessions.open({ ...own, session, folder, also_writes: [], brief })
  yield* sessions.message(session, "use it, on both sides")
})

export default fiber<Host>({
  name: "only",
  holds: "the test",
  run: Effect.gen(function*() {
    const { mstackHome } = yield* Place
    for (const change of yield* (yield* Store).rows("change", { state: "open" })) yield* openReviewer(change)
    const computer = layerPlatform({ home: mstackHome })
    const admission = Layer.fresh(layerAdmissionOver).pipe(Layer.provide(computer))
    yield* serveProducts.pipe(Effect.provide(Layer.mergeAll(layerPorts, computer, admission)))
  })
})
