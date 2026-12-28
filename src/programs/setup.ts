import { Effect, Layer, Stream } from "effect"
import { dirname } from "node:path"
import { isTheOwner } from "../core/program/caller.ts"
import type { Caller } from "../core/program/caller.ts"
import { everyProgram, program } from "../core/program/contract.ts"
import { setup } from "../core/program/contracts/setup.ts"
import { Place } from "../core/program/place.ts"
import { Refused } from "../core/schema/errors.ts"
import { layerStores } from "../core/state/index.ts"
import { ownerText } from "../owner-text/index.ts"
import { layerPlatform, layerSystem } from "../platform/layer.ts"
import { alone } from "./setup/alone.ts"
import { install } from "./setup/install.ts"
import { layerInstalled } from "./setup/installed.ts"
import { layerIsolation } from "./setup/isolation.ts"
import { look } from "./setup/look.ts"
import { remove } from "./setup/remove.ts"
import { upgrade } from "./setup/upgrade.ts"

const isolation = Layer.unwrap(Effect.map(Place, ({ mstackHome }) => layerIsolation(dirname(mstackHome))))

/** There may be no project, so there is no record that says the language. */
const texts = ownerText("es")

const layer = Layer.mergeAll(layerInstalled, isolation, layerStores).pipe(
  Layer.provideMerge(Layer.mergeAll(layerSystem, layerPlatform, texts))
)

/** It writes only with the yes of the owner: at the keyboard, or with their words from the chat of the project. */
const holdYes = (caller: Caller, { words }: { readonly words?: string }) =>
  isTheOwner(caller, words)
    ? Effect.void
    : Effect.fail(new Refused({
      rule: everyProgram.notYours,
      says: "Only the owner says yes to a change of this computer, and this has neither a person at a terminal nor their words",
      satisfy: "Show the owner what `mstack setup` says, and give what they answer as `words` from the chat of the project, or ask them to call this one in a terminal"
    }))

export default program(setup, {
  only: {
    run: (given, { caller }) => {
      const change = given.install === true ? install(given.host_key) : given.upgrade === true ? upgrade : given.remove === true ? remove : undefined
      return Stream.fromIterableEffect(change === undefined ? look : Effect.andThen(holdYes(caller, given), alone(change)))
    },
    print: ({ fix, says, what }) => `${what}: ${says}${fix === undefined ? "" : `\n  → ${fix}`}`,
    // Something that is needed is missing
    code: ({ needed, state }) => (needed && state === "missing" ? 1 : 0)
  }
}, layer)
