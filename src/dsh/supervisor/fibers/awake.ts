import { Effect, Exit, Scope } from "effect"
import { join } from "node:path"
import { itemsNow, preparedOf } from "../../../core/duties/items/ready.ts"
import { Place } from "../../../core/program/place.ts"
import { roleOf } from "../../../core/schema/address.ts"
import type { WaitsFor } from "../../../core/schema/duties.ts"
import { keepAwake, readYamlFile, yamlFiles } from "../../../core/schema/machine/index.ts"
import { Duties } from "../../../core/services/duties.ts"
import type { OwedNow } from "../../../core/services/duties.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Files, Platform } from "../../../core/services/platform.ts"
import { Stages } from "../../../core/services/stages.ts"
import { Store } from "../../../core/services/store.ts"
import { layerPlatform } from "../../../platform/layer.ts"

// "Going to sleep" in 05-supervisor.md: whether anything would go on by itself, now or at an hour that comes.

/** What ends with nobody at the computer. What waits for another role, or for the checks, is owed there and counted there. */
const endsByItself: ReadonlySet<WaitsFor | null> = new Set<WaitsFor | null>([null, "memory", "check slot", "account", "limit"])

/** The controller is the chat of the owner: nothing goes on there while nobody is. */
export const goesOn = ({ address, passed_to, waits_for }: Pick<OwedNow, "address" | "passed_to" | "waits_for">): boolean =>
  roleOf(passed_to ?? address) !== "controller" && (passed_to !== null || endsByItself.has(waits_for))

/** What the supervisor does itself has no duty of a role. */
const supervisorWorks = Effect.gen(function*() {
  const store = yield* Store
  if ((yield* store.row("session", { state: { in: ["starting", "busy", "waiting"] } })) !== undefined) return true
  const messages = yield* store.rows("inbox", { state: "waiting", wakes: { not: "no" } })
  if (messages.some(({ address }) => roleOf(address) !== "controller")) return true
  const changes = yield* (yield* Stages).open
  return changes.some(({ facts: { full, quick }, stage }) => stage === "checking" || stage === "queued" || full === "running" || quick === "running")
})

/** An item that is prepared opens by itself as soon as there is room, and until then nobody owes it. */
const itemWaits = Effect.map(itemsNow, (now) => preparedOf(now).length > 0)

/** On, unless the file says that it is off. One that cannot be read says nothing, and `mstack setup` tells the owner. */
const isWanted = Effect.gen(function*() {
  const text = yield* (yield* Files).readIfThere(join((yield* Place).mstackHome, yamlFiles.machine.name))
  return keepAwake(text === undefined ? undefined : yield* Effect.fromResult(readYamlFile(yamlFiles.machine, text)))
}).pipe(Effect.catch((error) => Effect.as(Effect.logWarning(`the computer is kept awake: ${error.message}`), true)))

const isNeeded = Effect.gen(function*() {
  if (!(yield* isWanted) || !(yield* (yield* Platform).pluggedIn)) return false
  return (yield* supervisorWorks) || (yield* (yield* Duties).now).some(goesOn) || (yield* itemWaits)
})

/** A Mac sleeps after a minute with nobody at it, or more. */
const between = "30 seconds"

export const stayAwake = Effect.scoped(Effect.gen(function*() {
  const platform = yield* Platform
  const all = yield* Effect.scope
  let held: Scope.Closeable | undefined
  while (true) {
    // What cannot be known now changes nothing
    const needed = yield* isNeeded.pipe(
      Effect.catch((error) => Effect.as(Effect.logWarning(`nobody knows now whether there is work: ${error.message}`), held !== undefined))
    )
    if (needed && held === undefined) {
      const one = yield* Scope.fork(all)
      yield* platform.keepAwake("the team has work that goes on by itself").pipe(Effect.provideService(Scope.Scope, one))
      held = one
    } else if (!needed && held !== undefined) {
      yield* Scope.close(held, Exit.void)
      held = undefined
    }
    yield* Effect.sleep(between)
  }
}))

export default fiber({
  name: "awake",
  holds: "keeping the computer awake while there is work",
  run: Effect.provide(stayAwake, layerPlatform)
})
