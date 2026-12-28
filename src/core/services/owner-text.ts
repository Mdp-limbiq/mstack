import { Context } from "effect"
import type { Effect } from "effect"
import type { Unavailable } from "../schema/errors.ts"

/**
 * The sentences that the owner reads, by group. Each group is one file for each language, in `src/owner-text/<language>/`,
 * written by the piece of its programs. The file adds its own type here, and the other languages have to have the same:
 *
 *     const inbox = { waits: (count: number) => `Esperan por ti: ${count}` }
 *     export default inbox
 *     declare module "../../core/services/owner-text.ts" {
 *       interface OwnerTexts { readonly inbox: typeof inbox }
 *     }
 */
export interface OwnerTexts {
  /** How to write to the owner, for the slot `{{owner.style}}`. */
  readonly style: string
}

/** Implemented by A1, `src/owner-text/index.ts`, with the `owner_language` of the project. */
export class OwnerText extends Context.Service<OwnerText, {
  readonly language: string
  readonly group: <K extends keyof OwnerTexts>(name: K) => Effect.Effect<OwnerTexts[K], Unavailable>
}>()("mstack/OwnerText") {}
