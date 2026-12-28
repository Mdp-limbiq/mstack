import type { AuthInteraction, OAuthCredential, Provider as PiProvider } from "@earendil-works/pi-ai"
import { Clock, Effect, Redacted, Schema } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"
import type { Refused } from "../../core/schema/errors.ts"
import { Time } from "../../core/schema/ids.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import type { Credential } from "../../core/services/accounts.ts"
import { signInEnded } from "./store.ts"

// The library of models that dsh uses: which models a provider has, and how its plan signs in and is renewed.

interface Library {
  readonly "providers/all": typeof import("@earendil-works/pi-ai/providers/all")
  readonly models: typeof import("@earendil-works/pi-ai/models")
}

/** With its name in a variable it stays out of the bundle. It finds its own files beside itself, and the same copy is dsh's. */
export const loadLibrary = <K extends keyof Library>(part: K) => {
  const name = `@earendil-works/pi-ai/${part}`
  return Effect.tryPromise({
    try: () => import(name) as Promise<Library[K]>,
    catch: (error) => new Unavailable({ needs: name, says: String(error) })
  })
}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/** The provider, as the library has it. */
export const reach = Effect.fnUntraced(function*({ id, reached_by: { provider } }: Provider) {
  const found = (yield* loadLibrary("providers/all")).builtinProviders().find((one) => one.id === provider)
  return found ?? (yield* new Unavailable({ needs: id, says: `this version of mstack does not know how to reach ${provider}` }))
})

const signInOf = Effect.fnUntraced(function*(provider: Provider) {
  const { auth }: PiProvider = yield* reach(provider)
  if (auth.oauth === undefined) {
    return yield* new Unavailable({ needs: provider.id, says: "this provider has no OAuth login in pi-ai. Its row in providers.yaml has to say `sign_in: key`" })
  }
  return auth.oauth
})

// ---------------------------------------------------------------- the sign-in, as it is kept

const SignIn = Schema.fromJsonString(Schema.Struct({ access: Schema.String, refresh: Schema.String, expires: Schema.Finite }))
const readSignIn = Schema.decodeUnknownSync(SignIn)

/** All that the library gave, as text: it has more than what mstack reads. */
const credentialOf = (provider: Provider, signIn: OAuthCredential) =>
  Effect.map(Clock.currentTimeMillis, (now): Credential => {
    const every = provider.renew_minutes === null ? Infinity : now + provider.renew_minutes * 60_000
    return {
      secret: Redacted.make(JSON.stringify(signIn)),
      renew_at: Time.make(new Date(Math.min(every, signIn.expires)).toISOString())
    }
  })

/** What goes in the request: the key, or the part of the sign-in that is one for an hour. */
export const bearerOf = (provider: Provider, { secret }: Credential): Redacted.Redacted<string> =>
  provider.sign_in === "key" ? secret : Redacted.make(readSignIn(Redacted.value(secret)).access)

/**
 * dsh waits 30 seconds for the lock of its credentials, and a renewal holds it,
 * so one that is slow has to end before whoever waits for it gives up.
 */
const renewalLasts = "15 seconds"

/** Of a sign-in that is over, the library says only the number in a text. */
const isOver = (message: string) => /\((400|401|403)\)/.test(message)

/** For `Credentials.current`. A key has nothing to renew. */
export const renewOf = (provider: Provider) => (old: Credential): Effect.Effect<Credential, Refused | Unavailable> =>
  provider.sign_in === "key" ? Effect.succeed(old) : Effect.gen(function*() {
    const { refresh } = yield* signInOf(provider)
    const last = JSON.parse(Redacted.value(old.secret)) as OAuthCredential
    const next = yield* Effect.tryPromise({
      try: (signal) => refresh(last, signal),
      catch: (error) => {
        const says = reasonOf(error)
        // The answer of the provider is not said: it may have what was sent
        return isOver(says) ? signInEnded(provider.id, "it no longer takes it") : new Unavailable({ needs: provider.id, says: `the sign-in was not renewed: ${says.split(":")[0]}` })
      }
    }).pipe(Effect.timeoutOrElse({
      duration: renewalLasts,
      orElse: () => Effect.fail(new Unavailable({ needs: provider.id, says: `the sign-in was not renewed: it did not answer in ${renewalLasts}` }))
    }))
    return yield* credentialOf(provider, next)
  })

/** The owner signs in, in a browser. `device` is a UUID that this computer keeps. */
export const signIn = (provider: Provider, device: string, interaction: Omit<AuthInteraction, "signal">) =>
  Effect.gen(function*() {
    const { login } = yield* signInOf(provider)
    const given = yield* Effect.tryPromise({
      try: (signal) => login({ ...interaction, signal }, { agentName: "mstack", getDeviceId: () => device }),
      catch: (error) => new Unavailable({ needs: provider.id, says: `nobody signed in: ${reasonOf(error).split(/\): /)[0]}` })
    })
    return yield* credentialOf(provider, given)
  })

/** The address of mail in the token, when it has one. Nobody promised it, so the owner is asked when it does not. */
export const mailIn = (credential: Credential): string | undefined => {
  try {
    const [, claims] = readSignIn(Redacted.value(credential.secret)).access.split(".")
    const found = JSON.parse(Buffer.from(claims ?? "", "base64url").toString()) as Record<string, unknown>
    const inside = Object.values(found).filter((one) => typeof one === "object" && one !== null) as ReadonlyArray<Record<string, unknown>>
    const mail = [found, ...inside].map((one) => one["email"]).find((one) => typeof one === "string" && one.includes("@"))
    return mail as string | undefined
  } catch {
    return undefined
  }
}

export const modelsOf = (provider: Provider) => Effect.map(reach(provider), (one) => one.getModels())
