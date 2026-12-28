import type { MethodRole } from "../schema/address.ts"
import type { TeamRole } from "../schema/ids.ts"
import type { MstackYaml } from "../schema/records/mstack-yaml.ts"
import type { Capability, Need } from "../services/capabilities.ts"
import type { Missing } from "../services/guidance.ts"
import { isUnasked } from "./rows.ts"

/** The same reason goes in the flag when the capability has been checked. */
export const missing = {
  browser: "This product has pages and this session has no browser. Say so in what you did not try.",
  "ios-simulator": "This product is an iOS app and this session has no simulator. Say so in what you did not try.",
  "image-input": "This model cannot see pictures: the review of this part goes to one that can."
}

/** The tools a session needs to try the product or compare pictures. */
export const required = (role: MethodRole, { product }: Pick<MstackYaml, "product">, pictures: boolean): ReadonlyArray<Missing> => {
  if (role !== "writer" && role !== "reviewer" && role !== "product") return []
  const needs: Array<keyof typeof missing> = []
  if (product.includes("web")) needs.push("browser")
  if (product.includes("ios")) needs.push("ios-simulator")
  if (role === "reviewer" && pictures) needs.push("image-input")
  return needs.map((need) => ({ need, says: missing[need] }))
}

/** Before a patch exists the probe must allow for one with pictures. */
export const mustHave = (yaml: Pick<MstackYaml, "product">) => (role: TeamRole): ReadonlySet<Need> =>
  new Set(required(role, yaml, true).map(({ need }) => need))

/** Only report tools that have actually been checked. */
export const lacking = (all: ReadonlyArray<Capability>, must: (role: TeamRole) => ReadonlySet<Need>): ReadonlyArray<Capability> =>
  all.filter(({ name, role, there, version }) => !there && !isUnasked({ name, version }) && role !== null && must(role).has(name))
