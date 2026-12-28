import { Context, Schema } from "effect"
import type { Effect, Scope } from "effect"
import type { Address } from "../schema/address.ts"
import { WaitsFor } from "../schema/duties.ts"
import type { PriorityClass } from "../schema/duties.ts"
import type { Unavailable } from "../schema/errors.ts"
import type { AccountId, PortBase } from "../schema/ids.ts"
import type { ProcessId } from "./platform.ts"

/** There is no place now. It is not a refusal: what it waits for wakes it. */
export class NotYet extends Schema.TaggedError<NotYet>()("NotYet", { waits_for: WaitsFor, says: Schema.String }) {
  override get message() {
    return this.says
  }
}

/** What goes first among the ones of one class. Whoever asks knows its items. */
export interface Rank {
  /** How many items wait for what this one does. */
  readonly unblocks?: number
  /** The `priority` of its item in the backlog. The lowest goes first, and one with none goes last. */
  readonly order?: number
}

/** The product of a change, running. */
export interface AskOfServe extends Rank {
  readonly purpose: "serve"
  readonly class: PriorityClass
  /** The ports that it had, for a page that somebody has open. They are given again when they are free. */
  readonly before?: typeof PortBase.Type | null
  /**
   * The ports of the other folder of the same reviewer, that compares the two: that one does not count as another product.
   * It is asked at each look, because the two wait at once and the other one has none until it got its place.
   */
  readonly beside?: Effect.Effect<typeof PortBase.Type | undefined, Unavailable>
  /** Whether nobody listens on the ten that start there. `src/core` has no network, so whoever asks brings it. */
  readonly areFree?: (base: number) => Effect.Effect<boolean>
}

export type Ask =
  /**
   * A turn of a role. Its account has a number of busy sessions at once. It is asked for again and again: by `who` it is
   * known as the same one, with the time that it waited.
   */
  | { readonly purpose: "session"; readonly account: AccountId; readonly class: PriorityClass; readonly who?: Address } & Rank
  /** A run of the checks. Only the actual quick suite marks `quick`, not standalone prepare. */
  | { readonly purpose: "check"; readonly class: PriorityClass; readonly quick?: true } & Rank
  | AskOfServe

export interface Admitted {
  /** The first of the ten ports that a run of the checks, or a product, has for itself. Null for a session. */
  readonly port_base: typeof PortBase.Type | null
  /** The most memory that it used, in bytes. What the next checks reserve comes from it. */
  readonly used: (bytes: number) => Effect.Effect<void, Unavailable>
  /** From now on the place is of that process: it lasts as long as it does, also when this one dies. */
  readonly give: (to: ProcessId) => Effect.Effect<void, Unavailable>
}

/**
 * The places of the computer, that its projects share through `machine.db`. Implemented by A8 in a simple way and whole
 * by B2, in `src/core/admission`, because `check` needs it in a shell too.
 */
export class Admission extends Context.Service<Admission, {
  /** At once or not at all. The place is free when the scope closes, or when this process no longer exists. */
  readonly take: (ask: Ask) => Effect.Effect<Admitted, NotYet | Unavailable, Scope.Scope>
  /** Writes that it waits, and takes the first place that is its turn. */
  readonly wait: (ask: Ask) => Effect.Effect<Admitted, Unavailable, Scope.Scope>
  /** Whether a new change fits, with its review and its checks. */
  readonly roomForChange: Effect.Effect<boolean, Unavailable>
  /** The system has been short of memory for two minutes: sessions at rest have to be closed. */
  readonly tight: Effect.Effect<boolean, Unavailable>
}>()("mstack/Admission") {}
