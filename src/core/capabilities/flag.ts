import { Effect } from "effect"
import type { TeamRole } from "../schema/ids.ts"
import type { Capability, Need } from "../services/capabilities.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { factsOf, raiseFlag } from "../tree/flag.ts"
import { roleLacksSince, serverLacksSince } from "./kept.ts"
import { lacking, missing, mustHave } from "./must.ts"
import { serversOf } from "./servers.ts"

interface Words {
  readonly its: string
  readonly without: string
  readonly remedy: string
}

const inCapabilities = (need: Need, example?: string): Pick<Words, "remedy"> => ({
  remedy: `Put it in \`capabilities\` of the project, and \`mstack capabilities --probe\` says whether it works.${example === undefined ? "" : ` For example: \`${need}: ${example}\``}`
})
const wordsOf = (need: Need, roles: string): Words => {
  switch (need) {
    case "browser":
      return { its: "a browser", without: missing[need], ...inCapabilities(need, `{ command: [mstack-browser], roles: [${roles}] }`) }
    case "ios-simulator":
      return { its: "an iOS simulator", without: missing[need], ...inCapabilities(need, `{ command: [mstack-simulator], roles: [${roles}], slots: 1 }`) }
    case "image-input":
      return {
        its: "a model that sees pictures",
        without: missing[need],
        remedy: "Give them another model in `roles` of the project."
      }
    default:
      return { its: `\`${need}\``, without: "", ...inCapabilities(need) }
  }
}

const textOf = (need: Need, rows: ReadonlyArray<Capability>) => {
  const roles = rows.map(({ role }) => role).join(", ")
  const { its, remedy, without } = wordsOf(need, roles)
  return `This product needs ${its} to be tried, and these roles have none: ${roles}. ${rows[0]!.says}.\n${without}\n${remedy}`
}

/**
 * One flag for each tool that is required and is not there, from the first day and whichever roles lack it.
 * Another one comes if it was named afterwards and does not work, and each time that it stops working: the last flag may
 * have been settled because it was repaired.
 */
export const flagLacking = Effect.fnUntraced(function*(all: ReadonlyArray<Capability>) {
  const { capabilities } = (yield* (yield* Records).get("project")).value.header
  const must = mustHave(yield* (yield* Records).mstackYaml())
  const isNamed = (need: Need, roles: ReadonlyArray<TeamRole | null>) => {
    const its = need === "browser" || need === "ios-simulator" || need === "computer-use" ? capabilities?.[need] : undefined
    return its?.roles.some((role) => roles.includes(role)) === true
  }
  /** From when the first of who gives it does not: a server, or dsh with the model of a role. */
  const sinceOf = Effect.fnUntraced(function*(need: Need, rows: ReadonlyArray<Capability>) {
    const servers = yield* Effect.forEach(serversOf(capabilities).filter((one) => one.need === need), serverLacksSince)
    const roles = yield* Effect.forEach(rows, ({ role }) => role === null || need !== "image-input" ? Effect.undefined : roleLacksSince(role, need))
    return [...servers, ...roles].filter((one) => one !== undefined).toSorted()[0]
  })
  for (const [need, rows] of Map.groupBy(lacking(all, must), ({ name }) => name)) {
    const isGiven = need === "image-input" || isNamed(need, rows.map(({ role }) => role))
    const since = isGiven ? yield* sinceOf(need, rows) : undefined
    // Somebody else asked again after this answer, and it is there
    if (isGiven && since === undefined) continue
    const state = isGiven ? `does not work since ${since}` : "is not named"
    yield* raiseFlag(yield* Store, { facts: factsOf("capability", need, state), subject: "general-cto", text: textOf(need, rows) })
  }
})
