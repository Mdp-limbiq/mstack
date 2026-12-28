import { Effect, Schedule } from "effect"
import type { Duration } from "effect"
import { Place } from "../../core/program/place.ts"
import { Address } from "../../core/schema/address.ts"
import { DatedId, ProjectName } from "../../core/schema/ids.ts"
import type { Time } from "../../core/schema/ids.ts"
import type { Account, Provider } from "../../core/schema/machine/index.ts"
import type { Project } from "../../core/schema/records/project.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { OwnerText } from "../../core/services/owner-text.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { ownerText } from "../../owner-text/index.ts"
import { renewOf } from "./pi.ts"
import { commandToSignIn, SignInEnds } from "./store.ts"

// The sign-ins of the plans stay alive while nobody works: 10-accounts.md. A role renews one when it needs it, and with no
// role nobody would for hours, and then the provider may refuse it. The dsh of every project does this, for all the
// accounts of the computer and not only its own: the store lets one of them renew, and the others read what it wrote.

/** In the log of who renewed one. The trial of a night counts them. */
export const wasRenewed = "its sign-in was renewed"

/** Whether a role of this project works with it. */
const isUsed = Effect.fnUntraced(function*(account: Account, { roles }: Project) {
  const accounts = yield* Accounts
  const { name } = yield* (yield* Place).project
  const pools = new Set(Object.values(roles).map(({ pool }) => pool))
  // A pool that is not open is of no account, and somebody else says it
  const its = yield* Effect.forEach(pools, (pool) =>
    accounts.ofPool(ProjectName.make(name), pool).pipe(Effect.catchTag("Refused", () => Effect.undefined)))
  return its.some((one) => one?.id === account.id)
})

const tellOwner = Effect.fnUntraced(function*(account: Account, since: Time, language: string) {
  const records = yield* Records
  const store = yield* Store
  const texts = yield* Effect.flatMap(OwnerText, (all) => all.group("sign-in")).pipe(Effect.provide(ownerText(language)))
  const [day, hour] = since.split("T") as [string, string]
  // The same one when it is tried again after a cut, and another one if it ends twice in a day
  const id = DatedId.make(`${day}-sign-in-${account.id}-${hour.replaceAll(/\D/g, "")}`)
  if ((yield* records.find("notice", id)) === undefined) {
    const text = texts.over({ who: account.identity ?? account.id, command: commandToSignIn(account.provider) })
    yield* records.write({
      records: [{ kind: "notice", id, rev: 0, value: { header: { format: "2.0", rev: 1, kind: "stopped" }, before: `# ${text}\n`, sections: [] } }],
      message: `Tell the owner that the sign-in of ${account.id} is over`,
      by: "supervisor"
    })
  }
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("outbox", { kind: "notice", subject: id })) !== undefined) return
      yield* tx.send({ kind: "notice", from: "supervisor", to: Address.make("controller"), subject: id, body: { notice: id, kind: "stopped" } })
    })
  )
})

/** Of the projects that use it, the first one that sees it tells it for all. One that nobody uses stops nothing. */
const tellIfUsed = Effect.fnUntraced(function*(account: Account) {
  const { value: { header } } = yield* (yield* Records).get("project")
  if (!(yield* isUsed(account, header))) return
  yield* (yield* SignInEnds).tellOnce(account, (since) => tellOwner(account, since, header.owner_language))
})

const keepOne = Effect.fnUntraced(function*(account: Account, provider: Provider) {
  const renew = renewOf(provider)
  yield* (yield* Credentials).current(account, (old) =>
    Effect.tap(renew(old), () => Effect.logInfo(`${account.id}: ${wasRenewed}`))
  ).pipe(
    Effect.catchIf((error) => error._tag === "Refused" && error.rule === "not-signed-in", () => tellIfUsed(account))
  )
})

/** One look at every account that signs in. What fails is said one time, until it works again: `failing` has them. */
export const lookAtSignIns = Effect.fnUntraced(function*(failing: Set<string>) {
  const accounts = yield* Accounts
  const sayOnce = <A, E extends { readonly message: string }, R>(what: string, work: Effect.Effect<A, E, R>) =>
    work.pipe(
      Effect.tap(() => Effect.sync(() => failing.delete(what))),
      Effect.catch((error) =>
        Effect.suspend(() => {
          if (failing.has(what)) return Effect.void
          failing.add(what)
          return Effect.logWarning(`${what}: the sign-in is not kept alive, and it is tried again without saying it: ${error.message}`)
        }))
    )
  yield* sayOnce("the accounts", Effect.gen(function*() {
    const providers = new Map((yield* accounts.providers).map((one) => [one.id, one]))
    const { accounts: all } = yield* accounts.file
    const plans = all.flatMap((account) => {
      const provider = providers.get(account.provider)
      return provider?.sign_in === "browser" ? [{ account, provider }] : []
    })
    // Together: the ones whose time did not come wait for nobody. The renewals go one after the other, by the lock of the
    // document, and a provider that does not answer holds the others for the 15 seconds that a renewal has
    yield* Effect.forEach(plans, ({ account, provider }) => sayOnce(account.id, keepOne(account, provider)), { concurrency: "unbounded", discard: true })
  }))
})

/**
 * Without end. It looks often and renews only the ones whose time came (`renew_minutes`), so one that came while the
 * computer slept is renewed as soon as it wakes.
 */
export const keepSignedIn = (every: Duration.Input = "1 minute") =>
  Effect.suspend(() => Effect.repeat(lookAtSignIns(new Set()), Schedule.spaced(every)))
