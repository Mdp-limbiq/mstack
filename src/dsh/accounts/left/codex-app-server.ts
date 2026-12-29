import { Deferred, Effect, Schema, Stream } from "effect"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Left, LeftReader } from "../../../core/accounts/left.ts"
import { identityOf } from "../../../core/accounts/identity.ts"
import { Place } from "../../../core/program/place.ts"
import { version } from "../../../core/program/version.ts"
import { Unavailable } from "../../../core/schema/errors.ts"
import { Time } from "../../../core/schema/ids.ts"
import type { Account } from "../../../core/schema/machine/index.ts"
import { Files, Processes } from "../../../core/services/platform.ts"

// What is left of a plan, asked to the owner's own Codex. It reads its own sign-in, starts no turn, and mstack never
// opens its files. No answer of it goes in an error: it may have the address of mail of whoever signed in.

const program = "codex"
const patience = "30 seconds"
const maybe = <S extends Schema.Constraint>(schema: S) => Schema.optionalKey(Schema.NullOr(schema))

const Answer = Schema.fromJsonString(Schema.Struct({ id: Schema.Int, result: Schema.optionalKey(Schema.Unknown), error: Schema.optionalKey(Schema.Unknown) }))

/** `account/read`. */
const Who = Schema.Struct({ account: Schema.NullOr(Schema.Struct({ type: Schema.String, email: maybe(Schema.String) })) })

const Window = Schema.Struct({ usedPercent: Schema.Finite, windowDurationMins: maybe(Schema.Int), resetsAt: maybe(Schema.Finite) })
type Window = typeof Window.Type
/** `account/rateLimits/read`. */
const Limits = Schema.Struct({
  rateLimits: Schema.Struct({
    primary: maybe(Window),
    secondary: maybe(Window),
    credits: maybe(Schema.Struct({ hasCredits: Schema.Boolean, balance: maybe(Schema.String) }))
  }),
  /** The times that the owner may begin a window again before its hour. */
  rateLimitResetCredits: maybe(Schema.Struct({ availableCount: Schema.Int }))
})

const failed = (says: string) => new Unavailable({ needs: "the Codex of the owner", says })

const hour = 60
const day = 24 * hour
export const windowName = (minutes: number | null | undefined, otherwise: string): string => {
  if (minutes == null) return otherwise
  if (minutes === 7 * day) return "week"
  if (minutes % day === 0 && minutes > day) return `${minutes / day} d`
  return minutes % hour === 0 ? `${minutes / hour} h` : `${minutes} min`
}

const ofWindow = (one: Window | null | undefined, otherwise: string): ReadonlyArray<Left> =>
  one == null ? [] : [{
    window: windowName(one.windowDurationMins, otherwise),
    minutes: one.windowDurationMins ?? null,
    used_percent: one.usedPercent,
    amount: null,
    currency: null,
    // It says it in seconds
    resets_at: one.resetsAt == null ? null : Time.make(new Date(one.resetsAt * 1000).toISOString())
  }]

const ofAmount = (window: string, amount: number): Left => ({ window, minutes: null, used_percent: null, amount, currency: null, resets_at: null })

const ofLimits = ({ rateLimitResetCredits, rateLimits: { credits, primary, secondary } }: typeof Limits.Type): ReadonlyArray<Left> => {
  const balance = credits?.hasCredits === true && credits.balance != null ? Number(credits.balance) : NaN
  const its = [
    ...ofWindow(primary, "first window"),
    ...ofWindow(secondary, "second window"),
    ...(Number.isFinite(balance) ? [ofAmount("credits", balance)] : [])
  ]
  // Alone they say nothing of what is left
  return its.length === 0 || rateLimitResetCredits == null ? its : [...its, ofAmount("saved resets", rateLimitResetCredits.availableCount)]
}

/** An account that already names a folder keeps it, also when the owner signs in again. */
export const codexFolder = (mstackHome: string, { id, quota_from: path }: Account) => {
  if (path === undefined) return join(mstackHome, "credentials", "codex", id)
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path
}

export const signInCommand = (provider: string, account: string) => `mstack account sign-in ${provider} ${account}`

const signedOut = ({ id, provider }: Account) =>
  failed(`it is not signed in to a plan for ${id}. Run \`${signInCommand(provider, id)}\` in a terminal`)

/** Its answers, each one by the number of its question. */
const open = Effect.fnUntraced(function*(folder: string) {
  const running = yield* (yield* Processes).start(program, ["app-server"], {
    cleanEnv: true,
    env: { PATH: process.env["PATH"] ?? "", HOME: homedir(), CODEX_HOME: folder },
    endAfter: "2 seconds"
  }).pipe(Effect.mapError((error) => error.says.includes("ENOENT") ? failed("codex was not found. Install Codex CLI and put codex on PATH") : error))
  const waiting = new Map<number, Deferred.Deferred<unknown, Unavailable>>()
  const gone = yield* Deferred.make<never, Unavailable>()
  const hear = Effect.fnUntraced(function*(line: string) {
    // It says other things too, that nobody asked for
    const answer = yield* Schema.decodeUnknownEffect(Answer)(line).pipe(Effect.orElseSucceed(() => undefined))
    const its = answer === undefined ? undefined : waiting.get(answer.id)
    if (answer === undefined || its === undefined) return
    yield* answer.error === undefined ? Deferred.succeed(its, answer.result) : Deferred.fail(its, failed("it answered with an error"))
  })
  yield* running.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(hear),
    Effect.andThen(Deferred.fail(gone, failed("it ended before it answered"))),
    Effect.catch((error) => Deferred.fail(gone, error)),
    Effect.forkScoped
  )
  yield* Effect.forkScoped(Effect.ignore(Stream.runDrain(running.stderr)))

  const send = (message: object) => running.write(`${JSON.stringify(message)}\n`)
  let asked = 0
  const ask = Effect.fnUntraced(function*<S extends Schema.Codec<unknown, unknown>>(method: string, params: object | null, schema: S) {
    asked += 1
    const its = yield* Deferred.make<unknown, Unavailable>()
    waiting.set(asked, its)
    yield* send({ id: asked, method, ...(params === null ? {} : { params }) })
    const said = yield* Effect.raceFirst(Deferred.await(its), Deferred.await(gone)).pipe(
      Effect.mapError(({ says }) => failed(`${says} to \`${method}\``))
    )
    return (yield* Schema.decodeUnknownEffect(schema)(said).pipe(
      Effect.mapError(() => failed(`its answer to \`${method}\` is not the one of the version that was read`))
    )) as S["Type"]
  })
  return { ask, send }
})

/** Nothing of another account is shown: its figures would be taken for the ones of this one. */
const refuseAnother = (account: Account, mail: string | null | undefined) => {
  if (mail == null) return failed(`it does not say who signed in, so nobody knows whether it is ${account.id}`)
  const its = identityOf(mail)
  const isSame = account.identity_sha256 === undefined ? its.identity === account.identity : its.identity_sha256 === account.identity_sha256
  return isSame ? undefined : failed(`it is signed in to an account that is not ${account.id}`)
}

const read: LeftReader = (account) =>
  Effect.gen(function*() {
    const folder = codexFolder((yield* Place).mstackHome, account)
    // Only the owner makes the folder. Starting Codex could make it too.
    const there = yield* (yield* Files).info(folder).pipe(Effect.mapError(() => failed("its folder cannot be read")))
    if (there === undefined) return yield* signedOut(account)
    const codex = yield* open(folder)
    yield* codex.ask("initialize", { clientInfo: { name: "mstack", title: "mstack", version } }, Schema.Unknown)
    yield* codex.send({ method: "initialized" })
    const who = (yield* codex.ask("account/read", { refreshToken: false }, Who)).account
    if (who?.type !== "chatgpt") return yield* signedOut(account)
    const no = refuseAnother(account, who.email)
    if (no !== undefined) return yield* no
    const its = ofLimits(yield* codex.ask("account/rateLimits/read", null, Limits))
    return its.length > 0 ? its : yield* failed("it gave no window")
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({ duration: patience, orElse: () => Effect.fail(failed(`it did not answer in ${patience}`)) })
  )

export default read
