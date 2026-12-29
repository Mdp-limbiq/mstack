import { Clock, Effect, Schedule, Stream } from "effect"
import { finishCutUses, itemsHeld, leaveTry, nextTry, readAccountAt, readHeld, readWhatIsDue, takeTry } from "../../../core/accounts/index.ts"
import { requestTitle } from "../../../core/owner/titles.ts"
import { Place } from "../../../core/program/place.ts"
import type { Address } from "../../../core/schema/address.ts"
import { parseDutyId } from "../../../core/schema/duties.ts"
import type { AccountId, Uuid } from "../../../core/schema/ids.ts"
import { Accounts } from "../../../core/services/accounts.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Sessions } from "../../../core/services/host.ts"
import { OwnerText } from "../../../core/services/owner-text.ts"
import { Records } from "../../../core/services/records.ts"
import { MachineStore, Store } from "../../../core/services/store.ts"
import { layerStores } from "../../../core/state/index.ts"
import { ownerText } from "../../../owner-text/index.ts"
import { credentialsOf } from "../../accounts/credentials.ts"
import { tryAccount } from "../../accounts/try.ts"
import { Dsh } from "../../roles/dsh.ts"
import { AtWork } from "../at-work.ts"
import type { Host } from "../host.ts"
import { tellOwner } from "../../../core/duties/state/tell-owner.ts"
import { tellLow } from "../low.ts"
import { choiceOf } from "../session-of.ts"
import { dropGoal, tasksNow } from "../settle.ts"
import { orEvery } from "../ticks.ts"

// What the quota of an account needs that is not a turn: reading what is left, asking again one that gave no hour, giving
// each session the account that the owner chose, and what a limit of a request stops. It chooses no account.

const minute = 60_000

const orSaid = Effect.fnUntraced(function*<A, E extends { readonly message: string }, R>(what: string, work: Effect.Effect<A, E, R>) {
  const { logger } = yield* Dsh
  yield* work.pipe(Effect.catch((error) => Effect.sync(() => logger.error(`${what}: ${error.message}`))))
})

// ---------------------------------------------------------------- what is left

/** The accounts of what is owed now, whether it goes on or waits, of the turns that go on, and of the items that nobody may open yet. */
export const usedNow = Effect.gen(function*() {
  const accountAt = yield* readAccountAt
  const busy = yield* (yield* Store).rows("session", { state: { in: ["busy", "waiting"] } })
  const owed = (yield* tasksNow).flatMap(({ who }) => accountAt(who)?.account.id ?? [])
  const held = [...(yield* itemsHeld).values()].flatMap(({ account }) => account ?? [])
  return new Set<AccountId>([...busy.map(({ account }) => account), ...owed, ...held])
})

/** The ones that wait for a request to be able to go on, and nobody can say whether they may. One notice for each time. */
export const tellNotRead = Effect.gen(function*() {
  const store = yield* Store
  const rows = yield* store.rows("duty_state", { waits_for: "limit" })
  const heldBy = yield* readHeld()
  const all = [...rows.map(({ duty }) => heldBy(parseDutyId(duty))), ...(yield* itemsHeld).values()]
  const stopped = new Map(all.flatMap((held) => held?.why === "not read" ? [[held.request, held] as const] : []))
  if (stopped.size === 0) return
  const records = yield* Records
  const { owner_language } = (yield* records.get("project")).value.header
  const texts = yield* Effect.flatMap(OwnerText, (all) => all.group("accounts")).pipe(Effect.provide(ownerText(owner_language)))
  const now = yield* Clock.currentTimeMillis
  for (const { account, error, read_at, request } of stopped.values()) {
    // Of one that never could be read there is no hour, and then it is one for each day
    const since = read_at === undefined ? now - now % (24 * 60 * minute) : Date.parse(read_at) + 60 * minute
    const title = requestTitle((yield* records.get("request", request)).value)
    yield* tellOwner({ kind: "notice", name: `limit-${request.slice("2026-12-23-".length)}`, since, ...texts.limitNotRead({ account: account!, request: title, why: error }) })
  }
})

export const readEveryTenMinutes = Effect.gen(function*() {
  const tried = new Map<AccountId, number>()
  const machine = yield* MachineStore
  yield* Stream.runForEach(orEvery(machine.changes, Effect.succeed(minute)), () => Effect.gen(function*() {
    yield* orSaid("what is left of the accounts was not read", Effect.andThen(readWhatIsDue(tried, usedNow), tellNotRead))
    yield* orSaid("the owner was not told of low quota", tellLow)
  }))
})

// ---------------------------------------------------------------- one that is spent, and nobody says until when

/** Who waits for each account, by the table: one that never started has no session. */
const waitingFor = Effect.gen(function*() {
  const rows = yield* (yield* Store).rows("duty_state", { waits_for: "account" })
  if (rows.length === 0) return new Map<AccountId, Address>()
  const accountAt = yield* readAccountAt
  return new Map(rows.flatMap(({ duty }) => {
    const { address } = parseDutyId(duty)
    const id = accountAt(address)?.account.id
    return id === undefined ? [] : [[id, address] as const]
  }))
})

/**
 * One short request, with the model of who waits for it. The one that answers opens the account for all the projects.
 * `left`: until when each one is of the roles, because the request said nothing of its quota.
 */
export const askAgain = Effect.fnUntraced(function*(left: Map<AccountId, number>) {
  const accounts = yield* Accounts
  const { logger } = yield* Dsh
  for (const [id, address] of yield* waitingFor) {
    const { account, provider, state } = yield* accounts.now(id)
    const now = yield* Clock.currentTimeMillis
    if (state.state !== "spent" || state.resets_at !== null || (left.get(id) ?? 0) > now || !(yield* takeTry(id))) continue
    const answer = yield* Effect.flatMap(choiceOf(address), ({ model }) => tryAccount(account, provider, model)).pipe(
      Effect.catch((error) => Effect.succeed({ _tag: "Unknown", says: error.message } as const))
    )
    if (answer._tag === "Open") {
      yield* accounts.opened(id)
      yield* (yield* Store).transaction((tx) => tx.event({ actor: "supervisor", kind: "account.open", subject: id, data: { account: id } }))
    } else if (answer._tag === "Spent") {
      yield* accounts.turnEnded(id, { _tag: "Spent", code: answer.code, resets_at: null })
    } else {
      left.set(id, now + provider.spent.ask_again_minutes * minute)
      yield* leaveTry(id)
      logger.warn(`${id} was asked again and it is not known whether it has quota: ${answer.says}`)
    }
  }
})

const askWhenDue = Effect.gen(function*() {
  const machine = yield* MachineStore
  const left = new Map<AccountId, number>()
  yield* Stream.runForEach(orEvery(machine.changes, nextTry), () => orSaid("a spent account was not asked again", askAgain(left)))
})

// ---------------------------------------------------------------- the account that the owner chose, and the limits

/**
 * Each session with the account of its row in the table now. One in a turn takes it when the turn ends: until then no
 * round of its goal begins, because it would go on with the old one. Gives whether some is left.
 */
export const takeChosen = Effect.gen(function*() {
  const store = yield* Store
  const sessions = yield* Sessions
  const { opening } = yield* AtWork
  const accountAt = yield* readAccountAt
  let isLeft = false
  for (const { account, address, id } of yield* store.rows("session", { state: { in: ["idle", "busy", "waiting"] } })) {
    const chosen = accountAt(address)?.account.id
    if (chosen === undefined || chosen === account) continue
    const isMoved = yield* opening.withPermit(Effect.gen(function*() {
      const now = yield* sessions.look(id)
      const changed = yield* store.transaction((tx) => now?.idle === false ? Effect.succeed(0) : tx.update("session", { id, state: "idle" }, { account: chosen }))
      if (changed > 0 && now !== undefined) yield* sessions.useAccount(id, chosen).pipe(Effect.catchTag("NotOpen", () => Effect.void))
      return changed > 0
    }))
    if (isMoved) continue
    isLeft = true
    yield* dropGoal(id)
  }
  return isLeft
})

/** No round begins for what a limit holds. The turn that goes on ends. */
export const dropHeldGoals = Effect.gen(function*() {
  const { goals } = yield* AtWork
  if (goals.size === 0) return
  const heldBy = yield* readHeld()
  const isHeld = (session: Uuid) => goals.get(session)?.some(({ id }) => heldBy(parseDutyId(id)) !== undefined) === true
  for (const session of [...goals.keys()].filter(isHeld)) yield* dropGoal(session)
})

/** One that was cut while this runs waits a minute at most, and one that cannot be finished is said once each minute. */
const finishCut = Effect.gen(function*() {
  const project = yield* (yield* Place).project
  yield* Effect.repeat(orSaid("a change of account that was cut was not finished", finishCutUses(project)), Schedule.spaced(minute))
})

/** A limit begins and ends at a whole minute. */
const nextMinute = Effect.map(Clock.currentTimeMillis, (now) => minute - now % minute)

const followOwner = Effect.gen(function*() {
  const store = yield* Store
  // Who moved nothing since it began does not know what is left from before
  let seen = -1
  let isLeft = true
  const pass = Effect.gen(function*() {
    yield* orSaid("the goals of what waits for its limit were not taken away", dropHeldGoals)
    const last = (yield* store.row("event", { kind: "account.used" }, { order: ["-seq"] }))?.seq ?? 0
    if (last === seen && !isLeft) return
    yield* orSaid("a session did not take the account that the owner chose", Effect.map(takeChosen, (left) => {
      seen = last
      isLeft = left
    }))
  })
  yield* Stream.runForEach(orEvery(store.changes, nextMinute), () => orSaid("the store was not read", pass))
})

export default fiber<Host>({
  name: "quota",
  holds: "reading what is left of each account, and going on by itself when it comes back",
  run: Effect.gen(function*() {
    const services = yield* credentialsOf(yield* Dsh).services()
    yield* Effect.all([finishCut, readEveryTenMinutes, askWhenDue, followOwner], { concurrency: "unbounded", discard: true }).pipe(
      Effect.provide(layerStores),
      Effect.provideContext(services)
    )
  })
})
