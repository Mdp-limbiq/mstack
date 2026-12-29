import { Clock, Effect, Option } from "effect"
import { itemsHeld, planHour, readAccountAt, readHeld } from "../accounts/index.ts"
import type { Held } from "../accounts/index.ts"
import { waitsForPlace } from "../admission/sessions.ts"
import type { Address } from "../schema/address.ts"
import { stillOwed } from "../pending/now.ts"
import { dutyKinds, parseDutyId } from "../schema/duties.ts"
import type { DutyParts, WaitsFor } from "../schema/duties.ts"
import type { AccountId, ChangeName, DatedId, Sha256, Time } from "../schema/ids.ts"
import type { DutyStateRow, SessionRow } from "../schema/tables/index.ts"
import { Place } from "../program/place.ts"
import { Files } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { MachineStore, Store } from "../services/store.ts"

// What does not go on, and why. The supervisor writes it beside each duty.

export interface WaitingDuty extends DutyParts {
  readonly revision: Sha256
  readonly since: Time
  readonly waits_for: WaitsFor | null
  /** Its attempts ended, and somebody else has to say how to go on. */
  readonly passed_to: Address | null
  /** Only of one that waits for an account, or for the part of its plan. */
  readonly account: AccountId | undefined
  /** Why it has no place, when that is what it waits for. An account that is not spent has all its sessions at work. */
  readonly place: string | undefined
  /** When it goes on by itself: the provider said it, or it is the one of the limit. */
  readonly until: Time | undefined
  /** The provider said no hour, and this is the one of the plan: it may be of another limit. */
  readonly plan_until: Time | undefined
  /** With no hour of the provider: when it is tried again. */
  readonly next_try_at: Time | undefined
  /** Only of one that waits for the limit of its request. */
  readonly held: Held | undefined
}

/** A row stays when its duty ends, so what it is about says whether it still counts. */
const stillOpen = Effect.fnUntraced(function*({ kind, subject }: DutyParts, since: Time) {
  if (dutyKinds[kind].subject === "change") {
    const change = yield* (yield* Store).row("change", { name: subject as ChangeName })
    return change !== undefined && ["opening", "open"].includes(change.state)
  }
  if (dutyKinds[kind].subject === "product-ask") return (yield* (yield* Records).find("product-ask", subject))?.value.header.state === "asked"
  if (dutyKinds[kind].subject === "pending") return yield* stillOwed(subject, since)
  const state = dutyKinds[kind].requestState
  if (state === undefined) return true
  return (yield* (yield* Records).find("request", subject as DatedId))?.value.header.state === state
})

/** The one that is not over, or the last one that was seen. */
const sessionOf = (sessions: ReadonlyArray<SessionRow>): SessionRow | undefined =>
  sessions.find(({ state }) => state !== "ended") ??
    [...sessions].sort((a, b) => ((a.last_seen_at ?? "") < (b.last_seen_at ?? "") ? 1 : -1))[0]

/** By the table of the project, for who has the files of the computer: a role that never started has no session that says it. */
const byTable = Effect.gen(function*() {
  const files = Option.getOrUndefined(yield* Effect.serviceOption(Files))
  const place = Option.getOrUndefined(yield* Effect.serviceOption(Place))
  if (files === undefined || place === undefined) return undefined
  return yield* Effect.all({ accountAt: readAccountAt, heldBy: readHeld() }).pipe(Effect.provideService(Files, files), Effect.provideService(Place, place))
})

/** What waits and no duty says, for who has the files of the computer. */
export const readItemsHeld = Effect.gen(function*() {
  const files = Option.getOrUndefined(yield* Effect.serviceOption(Files))
  const place = Option.getOrUndefined(yield* Effect.serviceOption(Place))
  if (files === undefined || place === undefined) return new Map<string, Held>()
  return yield* itemsHeld.pipe(Effect.provideService(Files, files), Effect.provideService(Place, place))
})

const ofProvider: ReadonlySet<WaitsFor | null> = new Set<WaitsFor | null>(["account", "limit"])

export const waitingDuties = Effect.gen(function*() {
  const store = yield* Store
  const now = yield* Clock.currentTimeMillis
  const newest = new Map<string, DutyStateRow>()
  for (const row of yield* store.rows("duty_state", {}, { order: ["since"] })) {
    // Revisions of a pending can share the hour it was given. A wait that ended must not hide the current one.
    if (row.duty.startsWith("pending:") && row.waits_for === null && row.passed_to === null) continue
    newest.set(row.duty, row)
  }

  // A retired duty no longer waits, even in an old store
  const rows = [...newest.values()].filter((row) => (row.waits_for !== null || row.passed_to !== null) &&
    !row.duty.startsWith("rethink:"))
  const table = rows.some(({ passed_to, waits_for }) => ofProvider.has(waits_for) || passed_to !== null) ? yield* byTable : undefined
  const places = (yield* waitsForPlace).filter(({ purpose }) => purpose === "session")

  return yield* Effect.forEach(rows, (row) =>
    Effect.gen(function*() {
      const duty = parseDutyId(row.duty)
      if (!(yield* stillOpen(duty, row.since))) return []
      // Of one that passed up nobody writes why it waits
      const held = row.waits_for === "limit" || row.passed_to !== null ? table?.heldBy({ ...duty, passed_to: row.passed_to }) : undefined
      const waits_for = held === undefined ? row.waits_for : "limit"
      const place = row.passed_to === null ? places.find((one) => one.who === duty.address && one.waits_for === waits_for) : undefined
      const account = waits_for === "account"
        ? place?.account ?? table?.accountAt(duty.address)?.account.id ?? sessionOf(yield* store.rows("session", { address: duty.address }))?.account
        : held?.account
      const machine = yield* MachineStore
      const state = waits_for === "account" && account !== undefined ? yield* machine.row("account_state", { account }) : undefined
      // One that a spent account holds does not stand in the line, so with no account and no place it is of the quota
      const isOfPlace = waits_for === "account" ? account !== undefined && state?.state !== "spent" : place !== undefined
      const plan = waits_for === "account" && account !== undefined && !isOfPlace && state?.resets_at == null
        ? planHour(yield* machine.rows("account_window", { account }), now)
        : undefined
      const waiting: WaitingDuty = {
        ...duty,
        revision: row.revision,
        since: row.waits_since ?? row.since,
        waits_for,
        passed_to: row.passed_to,
        account,
        place: isOfPlace ? place?.says ?? "all its places are taken" : undefined,
        until: held?.until ?? state?.resets_at ?? undefined,
        plan_until: plan,
        next_try_at: state?.next_try_at ?? undefined,
        held
      }
      return [waiting]
    })).pipe(Effect.map((all) => all.flat()))
})
