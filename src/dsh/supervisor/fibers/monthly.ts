import { Clock, Effect, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { isKey, keepMonth, monthIsReached, readAccountsOfTable, recordsOf, storeOf } from "../../../core/accounts/index.ts"
import type { Key, MonthNow } from "../../../core/accounts/index.ts"
import { askOwner } from "../../../core/owner/ask.ts"
import { carryOut, toDo } from "../../../core/owner/intents.ts"
import { localDay } from "../../../core/owner/local-time.ts"
import type { Call } from "../../../core/program/contract.ts"
import { Place } from "../../../core/program/place.ts"
import type { Project } from "../../../core/program/place.ts"
import { readOpened } from "../../../core/records/machine-files.ts"
import { accountOf } from "../../../core/records/opened.ts"
import { titleOf } from "../../../core/schema/body.ts"
import { DatedId, Time, Uuid } from "../../../core/schema/ids.ts"
import { keyLimitOf } from "../../../core/schema/records/decision.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { OwnerText } from "../../../core/services/owner-text.ts"
import { Records } from "../../../core/services/records.ts"
import type { KeptRecord } from "../../../core/services/records.ts"
import { MachineStore, Store } from "../../../core/services/store.ts"
import { layerStores } from "../../../core/state/index.ts"
import { ownerText } from "../../../owner-text/index.ts"
import { credentialsOf } from "../../accounts/credentials.ts"
import { Dsh } from "../../roles/dsh.ts"
import type { Host } from "../host.ts"
import { tellOwner } from "../../../core/duties/state/tell-owner.ts"
import { hourOfOwner, textsForOwner } from "../owner.ts"
import { orEvery } from "../ticks.ts"

// What a key spends in its month, for the owner: a notice at 80 %, and at the limit one question, whose answer changes it.
// The limit itself is held where the requests go out: src/dsh/accounts/keys.ts.

const minute = 60_000
const noticeAt = 0.8

const callOfMine = (): Call => ({ caller: { _tag: "Supervisor" }, requestId: Uuid.make(randomUUID()) })

const projectsHere = Effect.map(Effect.flatMap(Place, ({ projects }) => projects), (all) => all.filter(({ host }) => host === null))

/**
 * In every project of this computer: a key is of all of them, and its owner is told once. One that cannot be read, because
 * its folder or its records are not there any more, is said and left out: the work of the others does not wait for it.
 */
const inEach = Effect.fnUntraced(function*<A, E extends { readonly message: string }, R>(look: (project: Project, isOwn: boolean) => Effect.Effect<ReadonlyArray<A>, E, R>) {
  const { logger } = yield* Dsh
  const { path } = yield* (yield* Place).project
  return (yield* Effect.forEach(yield* projectsHere, (project) =>
    project.path === path
      ? look(project, true)
      : look(project, false).pipe(Effect.catch(({ message }) =>
        Effect.sync((): ReadonlyArray<A> => {
          logger.warn(`the project ${project.name} cannot be read, and what a key spends is said without it: ${message}`)
          return []
        }))))).flat()
})

interface KeyMonth extends MonthNow {
  readonly key: Key
}

const words = Effect.fnUntraced(function*({ key, most, spent, until }: KeyMonth) {
  const { header: { owner_language, roles } } = (yield* (yield* Records).get("project")).value
  const all = yield* textsForOwner
  const { name } = yield* (yield* Place).project
  const opened = yield* readOpened
  const its = Object.entries(roles).filter(([, { pool }]) => accountOf(opened, name, pool)?.id === key.id)
  const names = [...new Set(its.map(([role]) => all.roles[role.split("/")[0] as keyof typeof all.roles]))]
  const texts = yield* Effect.flatMap(OwnerText, (all) => all.group("monthly")).pipe(Effect.provide(ownerText(owner_language)))
  return { texts, month: { account: key.id, spent, most, during: Date.parse(until) - 1, until: hourOfOwner(until), roles: names } }
})

// ---------------------------------------------------------------- the notice

const tellNear = Effect.fnUntraced(function*(now: KeyMonth) {
  const { month, texts } = yield* words(now)
  const day = localDay(Time.make(new Date(month.during).toISOString()), Intl.DateTimeFormat().resolvedOptions().timeZone)
  const name = `month-${now.key.id}-${day.slice(0, 7)}-${String(now.most).replace(".", "-")}`
  const told = yield* inEach((project) => Effect.flatMap(recordsOf(project), (records) => records.list("notice")))
  if (told.some(({ id }) => id.includes(`-${name}-`))) return
  yield* tellOwner({ kind: "spending", name, since: yield* Clock.currentTimeMillis, ...texts.near(month) })
})

// ---------------------------------------------------------------- the question

/** More than what is spent already: with less, the yes of the owner would leave the work waiting. */
const amounts = ({ most, spent }: MonthNow) => {
  const step = Math.max(5, Math.ceil(most / 2))
  const first = most + step * Math.max(1, Math.floor((spent - most) / step) + 1)
  return [first, first + step] as const
}

const isAbout = ({ value: { header } }: KeptRecord<"decision">, key: string) =>
  header.asked_by === "supervisor" && header.kind === "money" && header.options !== "not recorded" &&
  header.options.some((one) => keyLimitOf(one)?.account === key)

/** What the owner was asked of this limit and month, in every project, and where an answer is halfway: the limit is still the old one. */
const askedBefore = (question: string, key: string) =>
  inEach((project, isOwn) =>
    Effect.gen(function*() {
      const all = yield* (yield* recordsOf(project)).list("decision")
      const its = all.filter((one) => isAbout(one, key) && one.value.header.state !== "withdrawn" && titleOf(one.value) === question)
      const replaced = new Set(all.map(({ value }) => value.header.replaces as string | undefined))
      // After the records: an answer writes its record, then the limit, and then closes its intent
      const store = yield* storeOf(project)
      return yield* Effect.forEach(its.filter(({ id }) => !replaced.has(id)), ({ id, value: { header: { answer, options } } }) =>
        Effect.map(store.row("intent", { kind: "answer", subject: id, done_at: null }), (cut) => ({
          id: DatedId.make(id),
          isOwn,
          isRaised: cut === undefined && answer !== null && options !== "not recorded" && options.some((one) => one.key === answer.key && keyLimitOf(one) !== undefined)
        })))
    }))

const ask = Effect.fnUntraced(function*(now: KeyMonth) {
  const { month, texts } = yield* words(now)
  const question = texts.question(month)
  const before = yield* askedBefore(question, now.key.id)
  // It went up with that answer, and then the owner put it back where it was: what waits needs another answer
  if (before.some(({ isRaised }) => !isRaised)) return
  if ((yield* readOpened).accounts.accounts.find(({ id }) => id === now.key.id)?.monthly_usd !== now.most) return
  const [first, second] = amounts(now)
  const raise = (key: string, monthly_usd: number) =>
    ({ key, text: texts.raise(monthly_usd), cost: texts.raiseCost(monthly_usd - now.most), sets: { account: now.key.id, monthly_usd } })
  // A program does not know whether the work is worth more money, so what it recommends spends nothing more
  yield* askOwner({
    kind: "money",
    question,
    replaces: before.find(({ isOwn }) => isOwn)?.id,
    case: texts.case(month),
    options: [{ key: "A", text: texts.stays(month), cost: texts.staysCost, recommended: true }, raise("B", first), raise("C", second)]
  }, callOfMine())
})

/** One that waits and whose limit or month is not the one of now: its answer would put an old amount over a newer one. */
const withdrawOld = Effect.fnUntraced(function*(months: ReadonlyArray<KeyMonth>) {
  const records = yield* Records
  const open = (yield* records.list("decision")).filter(({ value }) => value.header.state === "asked" && value.header.asked_by === "supervisor")
  for (const one of open) {
    const { options } = one.value.header
    const id = options === "not recorded" ? undefined : options.flatMap((option) => keyLimitOf(option)?.account ?? [])[0]
    if (id === undefined) continue
    const its = months.find(({ key }) => key.id === id)
    if (its?.isReached === true && (yield* words(its)).texts.question({ account: id, most: its.most, during: Date.parse(its.until) - 1 }) === titleOf(one.value)) continue
    yield* carryOut(callOfMine(), { kind: "answer", subject: one.id }, Effect.map(records.get("decision", one.id), (found) =>
      toDo({
        by: "supervisor",
        says: `Nobody has to answer ${one.id} any more`,
        records: [{ kind: "decision", id: one.id, rev: found.value.header.rev, value: { ...found.value, header: { ...found.value.header, state: "withdrawn" } } }],
        closes: one.id
      })), Effect.void)
  }
})

// ---------------------------------------------------------------- what the project knows of it

/** The first request that did not go out says that its account ended. That it was the month, and that it is back, is said here. */
const writeEvent = Effect.fnUntraced(function*({ isReached, key: { id } }: KeyMonth) {
  const store = yield* Store
  const last = yield* store.row("event", { kind: { in: ["account.spent", "account.open"] }, subject: id }, { order: ["-seq"] })
  const wasReached = last?.kind === "account.spent" && (last.data as { readonly code: string | null }).code === monthIsReached
  if (wasReached === isReached) return
  yield* store.transaction((tx) =>
    isReached
      ? tx.event({ actor: "supervisor", kind: "account.spent", subject: id, data: { account: id, code: monthIsReached } })
      : tx.event({ actor: "supervisor", kind: "account.open", subject: id, data: { account: id } }))
})

const isNear = ({ isReached, most, spent }: MonthNow) => !isReached && spent >= most * noticeAt

/** Each request of a key moves its month, and almost none of them changes something here. */
const markOf = (now: KeyMonth) => [now.key.id, now.most, now.until, now.isReached, isNear(now)].join(" ")

/** Gives false when another project of the computer is asking at this moment. */
export const lookAtMonths = Effect.fnUntraced(function*(seen: { mark: string | undefined }) {
  const keys = (yield* readAccountsOfTable).flatMap(({ account }) => isKey(account) ? [account] : [])
  const months = yield* Effect.forEach(keys, (key) => Effect.map(keepMonth(key), (now): KeyMonth => ({ ...now, key })))
  const mark = months.map(markOf).join("\n")
  if (mark === seen.mark) return true
  yield* withdrawOld(months)
  yield* Effect.forEach(months, writeEvent, { discard: true })
  const toTell = months.filter((one) => one.isReached || isNear(one))
  if (toTell.length > 0) {
    const machine = yield* MachineStore
    const isMine = yield* Effect.scoped(Effect.gen(function*() {
      const { lost } = yield* machine.lease("month-of-a-key", "2 minutes")
      yield* Effect.forEach(toTell, (one) => one.isReached ? ask(one) : tellNear(one), { discard: true }).pipe(Effect.raceFirst(lost))
      return true
    })).pipe(Effect.catchTag("LeaseTaken", () => Effect.succeed(false)))
    if (!isMine) return false
  }
  seen.mark = mark
  return true
})

const nextMinute = Effect.map(Clock.currentTimeMillis, (now) => minute - now % minute)

export default fiber<Host>({
  name: "monthly",
  holds: "the notice and the question about what a key spends in its month",
  run: Effect.gen(function*() {
    const dsh = yield* Dsh
    const services = yield* credentialsOf(dsh).services()
    const machine = yield* MachineStore
    const seen = { mark: undefined }
    yield* Stream.runForEach(orEvery(machine.changes, nextMinute), () =>
      lookAtMonths(seen).pipe(Effect.catch((error) => Effect.sync(() => dsh.logger.error(`the month of the keys was not looked at: ${error.message}`))))).pipe(
      Effect.provide(layerStores),
      Effect.provideContext(services)
    )
  })
})
