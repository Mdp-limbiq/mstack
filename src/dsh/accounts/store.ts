import type { CredentialRecord } from "@deepseek-ai/dsh-credentials"
import { Clock, Context, Effect, Layer, Redacted, Result } from "effect"
import { Refused, Unavailable } from "../../core/schema/errors.ts"
import { Time } from "../../core/schema/ids.ts"
import type { ProviderId } from "../../core/schema/ids.ts"
import type { Account } from "../../core/schema/machine/index.ts"
import { Credentials } from "../../core/services/accounts.ts"
import type { Credential } from "../../core/services/accounts.ts"
import type { FileFailed } from "../../core/services/platform.ts"
import { makeDocument } from "./document.ts"
import type { Decide } from "./document.ts"
import { endedRecord, keptIn, recordOf } from "./kept.ts"
import type { Kept } from "./kept.ts"

// The keys and the sign-ins of the computer, in the store of credentials of dsh: document.ts. A sign-in is renewed inside
// its lock, so by one at a time in the whole computer: the provider ends it when the same one is renewed twice.

/**
 * What the owner has to be told of a sign-in that is over, one time for all the projects of the computer. It is here and
 * not in `Credentials` because only who keeps the sign-ins alive asks for it: browser.ts.
 */
export class SignInEnds extends Context.Service<SignInEnds, {
  /**
   * Runs `tell` when the sign-in of this account is over and nobody told it. One that fails is asked for again the next
   * time, with the same hour. It does nothing for a sign-in that works.
   */
  readonly tellOnce: <E, R>(account: Account, tell: (since: Time) => Effect.Effect<void, E, R>) => Effect.Effect<void, E | FileFailed | Unavailable, R>
}>()("mstack/SignInEnds") {}

/** The same one that opened it: who signs in is known, and keeps the account that it has. */
export const commandToSignIn = (provider: ProviderId) => `mstack account add ${provider}`

const signsIn = (provider: ProviderId) => `The owner signs in again in a terminal: \`${commandToSignIn(provider)}\``

/** Not down: the provider answered that this sign-in is over. A renewal fails with it. */
export const signInEnded = (provider: ProviderId, says: string) => new Refused({ rule: "not-signed-in", says, satisfy: signsIn(provider) })

/** A key is asked for with its name, and the new one takes the place of the one that has it. */
export const signsInAgain = ({ key, monthly_usd, provider }: Account) =>
  key === undefined
    ? signsIn(provider)
    : `The owner gives the key again in a terminal, with the name ${key.slice("file:".length)}: \`${commandToSignIn(provider)} --monthly-usd ${monthly_usd ?? "<usd>"}\``

const notSignedIn = (account: Account, says: string) =>
  new Refused({ rule: "not-signed-in", says: `${account.id} ${says}`, satisfy: signsInAgain(account) })

type Working = Extract<Kept, { readonly _tag: "Works" }>
/** Undefined for one that opens nothing. */
const working = (kept: Kept): Working | undefined => kept._tag === "Works" ? kept : undefined

const mustWork = (account: Account, kept: Kept): Effect.Effect<Credential, Refused> => {
  if (kept._tag === "Nothing") return Effect.fail(notSignedIn(account, account.key === undefined ? "is not signed in here" : "has no key here"))
  if (kept._tag === "Ended") return Effect.fail(notSignedIn(account, "was signed out by its provider"))
  return Effect.succeed(kept.credential)
}

/** Nobody else changes a sign-in meanwhile, so it ends before who waits gives up: `renewalLasts` in pi.ts is the same. */
const tellingLasts = "15 seconds"
const tooSlow = ({ id }: Account) =>
  Effect.fail(new Unavailable({ needs: `the notice that the sign-in of ${id} is over`, says: `it was not written in ${tellingLasts}, and it is tried again` }))

const now = Effect.map(Clock.currentTimeMillis, (millis) => Time.make(new Date(millis).toISOString()))
const isDue = ({ renew_at }: Credential) =>
  Effect.map(Clock.currentTimeMillis, (now) => renew_at !== null && Date.parse(renew_at) <= now)

const make = Effect.gen(function*() {
  const document = yield* makeDocument
  const change = <A, E, R>(account: Account, decide: (now: Kept) => ReturnType<Decide<A, E, R>>, times?: number) =>
    document.change(account.id, (record) => decide(keptIn(record)), times)

  /** One that does not work is looked at again in the file: another program may have written it a moment ago. */
  const seen = Effect.fnUntraced(function*(account: Account) {
    const kept = keptIn(yield* document.read(account.id))
    return kept._tag === "Works" ? kept : yield* change(account, (now) => Effect.succeed([now, undefined]))
  })

  type Renewed = Effect.fn.Return<readonly [Result.Result<Credential, Refused>, CredentialRecord | undefined], Refused | Unavailable>
  const renewed = Effect.fnUntraced(function*(account: Account, kept: Kept, renew: (old: Credential) => Effect.Effect<Credential, Refused | Unavailable>): Renewed {
    const old = yield* mustWork(account, kept)
    // Whoever had the lock may have renewed it since it was looked at
    if (!(yield* isDue(old))) return [Result.succeed(old), undefined]
    const given = yield* Effect.result(renew(old))
    if (Result.isSuccess(given)) return [Result.succeed(given.success), recordOf(account, given.success)]
    const error = given.failure
    if (error._tag !== "Refused" || error.rule !== "not-signed-in") return yield* error
    return [Result.fail(notSignedIn(account, `was signed out by its provider: ${error.says}`)), endedRecord(yield* now, false)]
  })

  const ends = SignInEnds.of({
    tellOnce: Effect.fnUntraced(function*(account, tell) {
      const isTold = (kept: Kept) => kept._tag === "Works" || (kept._tag === "Ended" && kept.isTold)
      if (isTold(yield* seen(account))) return
      // Its hour is kept before: who tries it again after a cut says the same, and not a second time
      yield* change(account, (kept) =>
        Effect.map(now, (at) => [undefined, kept._tag === "Nothing" ? endedRecord(at, false) : undefined]))
      yield* change(account, (kept) =>
        kept._tag === "Ended" && !kept.isTold
          ? Effect.as(tell(kept.at).pipe(Effect.timeoutOrElse({ duration: tellingLasts, orElse: () => tooSlow(account) })), [undefined, endedRecord(kept.at, true)] as const)
          : Effect.succeed([undefined, undefined] as const))
    })
  })

  const credentials = Credentials.of({
    current: Effect.fnUntraced(function*(account, renew) {
      const kept = working(keptIn(yield* document.read(account.id)))
      if (kept !== undefined && !(yield* isDue(kept.credential))) return yield* mustWork(account, kept)
      return yield* Effect.flatMap(change(account, (now) => renewed(account, now, renew)), Effect.fromResult)
    }),
    refused: (account, { secret }) =>
      account.key !== undefined ? Effect.void : change(account, (kept) =>
        // Another one is there already, and is not the one that was refused
        Effect.succeed([undefined, kept._tag === "Works" && Redacted.value(kept.credential.secret) === Redacted.value(secret)
          ? recordOf(account, { secret, renew_at: Time.make(new Date(0).toISOString()) })
          : undefined])),
    // It waits as long as it has to: the owner signed in, and would have to do it again
    keep: (account, credential) => change(account, () => Effect.succeed([undefined, recordOf(account, credential)]), Infinity),
    isThere: (account) => Effect.map(seen(account), ({ _tag }) => _tag === "Works"),
    remove: ({ id }) => document.remove(id)
  })
  return Context.make(Credentials, credentials).pipe(Context.add(SignInEnds, ends))
})

/** `~/.mstack/credentials/credentials.yaml`. */
export const layerCredentials = Layer.effectContext(make)
