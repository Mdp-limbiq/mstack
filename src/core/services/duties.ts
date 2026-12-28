import { Context } from "effect"
import type { Effect } from "effect"
import type { Address } from "../schema/address.ts"
import type { DutyFacts, DutyKind, Owed, PriorityClass, WaitsFor } from "../schema/duties.ts"
import type { Unavailable } from "../schema/errors.ts"
import type { Sha256, Time } from "../schema/ids.ts"
import type { Place } from "../program/place.ts"
import type { Admission, Rank } from "./admission.ts"
import type { Git } from "./platform.ts"
import type { Records, RecordsError } from "./records.ts"
import type { Stages } from "./stages.ts"
import type { NewMessage, Store } from "./store.ts"

export type DutyError = RecordsError | Unavailable
/** What a duty may look at. It only reads: a duty is a question about the records and the store. */
export type DutyNeeds = Store | Records | Stages | Git | Place | Admission

/** One that holds now. */
export interface Owing<K extends DutyKind = DutyKind> {
  readonly address: Address
  readonly subject: string
  readonly since: Time
  /** They make its revision. */
  readonly facts: DutyFacts<K>
  /** When exact existing authorization, rather than the ordinary facts, is what makes this duty new. */
  readonly revision?: Sha256
  /** What else has to be known by who reads what is owed. It is not of its revision. */
  readonly also?: string | undefined
  /** It cannot go on yet, and why. Memory, places, accounts and limits are of the supervisor, and are not said here. */
  readonly waits_for?: Extract<WaitsFor, "owner" | "check" | "reply" | "cto">
}

/**
 * One file for each kind: `src/core/duties/<kind>.ts`, that ends with `export default duty({ … })`. It is found by
 * its name (`modulesIn("core/duties", dutyKindNames)`), so another piece adds its own and changes no list.
 */
export interface DutyFile<K extends DutyKind = DutyKind> {
  readonly kind: K
  readonly owes: Effect.Effect<ReadonlyArray<Owing<K>>, DutyError, DutyNeeds>
  /** What is owed, as a phrase that goes after "You owe": "the repair of round 1". For the message, the goal of dsh and `status`. */
  readonly says: (owing: Owing<K>) => string
  /** The message that gives it again, with all that the first one had. Without it, a `duty` with what it `says`. */
  readonly message?: (owing: Owing<K>) => Effect.Effect<NewMessage, DutyError, DutyNeeds>
}

export const duty = <const K extends DutyKind>(one: DutyFile<K>): DutyFile<K> => one

/** Its rank is the one of the item that it is about, if it is about one. */
export interface OwedNow extends Owed, Rank {
  /** Of what it is, however long it waits: the admission counts that by itself. */
  readonly class: PriorityClass
  /** The same one with the time that it waited for a place. All of them are given in its order. */
  readonly priority: PriorityClass
  readonly says: string
  /** This and the next three are of its row of `duty_state`. */
  readonly given: number
  readonly attempt: number
  readonly waits_for: WaitsFor | null
  readonly passed_to: Address | null
}

/** Implemented by A8, `src/core/duties`. One that passed up is given again with `giveAgain` of src/core/duties/state. */
export class Duties extends Context.Service<Duties, {
  /** All that is owed now, in the order in which it has to be given. A kind that fails is a flag, and hides no other one. */
  readonly now: Effect.Effect<ReadonlyArray<OwedNow>, DutyError>
  /** Whether it still holds with the same revision. */
  readonly holds: (duty: Pick<Owed, "id" | "revision">) => Effect.Effect<boolean, DutyError>
  /** Its message, with the id of this attempt. */
  readonly message: (duty: OwedNow) => Effect.Effect<NewMessage, DutyError>
}>()("mstack/Duties") {}
