import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { serversOf } from "../../../src/core/capabilities/index.ts"
import { required } from "../../../src/core/capabilities/must.ts"
import { Place } from "../../../src/core/program/place.ts"
import { Address } from "../../../src/core/schema/address.ts"
import { AccountId, ChangeName, Uuid } from "../../../src/core/schema/ids.ts"
import type { Need } from "../../../src/core/services/capabilities.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionPlan } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import { Records } from "../../../src/core/services/records.ts"
import { MachineStore, Store } from "../../../src/core/services/store.ts"
import { layerMachineStore } from "../../../src/core/state/index.ts"
import { letGo, take } from "../../../src/dsh/roles/uses.ts"
import { listen, tryInside } from "./seen.ts"

// The tools that dsh does not bring: what a reviewer of a product with pages has and does, and what it is told when it has
// none. The test says in the project which ones there are.

const role = "reviewer"

export default tryInside(Effect.gen(function*() {
  const sessions = yield* Sessions
  const store = yield* Store
  const files = yield* Files
  const { folder: project } = yield* Place
  const events = yield* listen
  const seen: Record<string, unknown> = {}

  const folder = join(project, ".mstack", "workspaces", "dates.review")
  yield* files.makeFolder(folder)
  const plan: SessionPlan = {
    session: Uuid.make(randomUUID()),
    address: Address.make("reviewer/dates"),
    role,
    change: ChangeName.make("dates"),
    model: "model-b",
    effort: "high",
    account: AccountId.make("main"),
    folder,
    also_writes: [],
    brief: yield* store.keepText("You are `reviewer/dates`.")
  }
  const listOf = (has: ReadonlySet<Need>) => [...has].toSorted()
  const missing = (has: ReadonlySet<Need>) => required(role, { product: ["web"] }, false).filter(({ need }) => !has.has(need))
  const turn = Effect.fnUntraced(function*(text: string) {
    yield* sessions.message(plan.session, text)
    const { event: { end } } = yield* events.until(plan.session, "TurnEnded")
    yield* events.until(plan.session, "Idle")
    return end._tag
  })

  const slots = Effect.map((yield* MachineStore).rows("slot", { purpose: "device" }), (all) => all.length)

  const will = yield* sessions.has(plan)
  seen["it will have"] = listOf(will)
  seen["missing"] = missing(will)
  seen["a writer will have"] = listOf(yield* sessions.has({ ...plan, role: "writer", model: "model-a" }))

  const works = join(project, "service-works")
  if ((yield* files.info(works)) !== undefined) {
    // It worked when it was asked, and not when the session opens
    yield* files.remove(works)
    seen["with one that stopped working"] = (yield* Effect.flip(sessions.open({ ...plan, session: Uuid.make(randomUUID()) }))).says
    seen["then it will have"] = listOf(yield* sessions.has(plan))
  }

  const { dsh_session, has } = yield* sessions.open(plan)
  seen["it has"] = listOf(has)
  // Another session has the screen in the first turn, and lets it go
  const { capabilities } = (yield* (yield* Records).get("project")).value.header
  const screen = serversOf(capabilities).find(({ need }) => need === "computer-use")
  if (screen !== undefined) yield* take("another", screen)
  seen["it looks at the page"] = yield* turn("look at the page")
  yield* letGo("another")
  // It let go before it said that it was idle, and one lets go after the other
  seen["slots between its turns"] = yield* slots
  yield* sessions.close(plan.session)
  seen["left in its folder"] = yield* files.list(folder)
  yield* sessions.resume({ ...plan, dsh_session })
  seen["it goes on"] = yield* turn("again")
  yield* sessions.close(plan.session)
  seen["slots that it left taken"] = yield* slots

  // For who counts what was used
  yield* store.transaction((tx) =>
    tx.insert("session", {
      id: plan.session,
      address: plan.address,
      role,
      change: null,
      account: plan.account,
      model: plan.model,
      effort: plan.effort,
      workspace: folder,
      wanted: "stop",
      state: "ended",
      dsh_session,
      brief_path: null,
      brief_sha256: null,
      turn: 2,
      tokens: 0,
      last_seen_at: null,
      end_reason: null
    } as never))
  return seen
}).pipe(Effect.provide(layerMachineStore)))
