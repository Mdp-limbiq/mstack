import type { CredentialRecord } from "@deepseek-ai/dsh-credentials"
import { Option, Redacted, Schema } from "effect"
import { Time } from "../../core/schema/ids.ts"
import type { Account } from "../../core/schema/machine/index.ts"
import type { Credential } from "../../core/services/accounts.ts"

// What mstack puts in the record of an account: a key as dsh has them, and in the payload of a plan, that dsh does not
// read, the sign-in or the hour at which it ended.

const SignIn = Schema.Struct({ secret: Schema.String.check(Schema.isMinLength(1)), renew_at: Schema.NullOr(Time) })
/** With no secret beside it: that one opens nothing any more. A new sign-in takes the place of all of it. */
const Ended = Schema.Struct({
  ended_at: Time,
  /** The owner was told. */
  told: Schema.optionalKey(Schema.Literal(true))
})
const Payload = Schema.Union([SignIn, Ended])

export type Kept =
  | { readonly _tag: "Works"; readonly credential: Credential }
  | { readonly _tag: "Ended"; readonly at: Time; readonly isTold: boolean }
  /** Nothing, or something that mstack did not write. */
  | { readonly _tag: "Nothing" }

const readPayload = Schema.decodeUnknownOption(Payload)

export const keptIn = (record: CredentialRecord | undefined): Kept => {
  if (record?.kind === "api-key" && record.key !== undefined) {
    return { _tag: "Works", credential: { secret: Redacted.make(record.key), renew_at: null } }
  }
  const payload = record?.kind === "grant" ? Option.getOrUndefined(readPayload(record.payload)) : undefined
  if (payload === undefined) return { _tag: "Nothing" }
  return "secret" in payload
    ? { _tag: "Works", credential: { secret: Redacted.make(payload.secret), renew_at: payload.renew_at } }
    : { _tag: "Ended", at: payload.ended_at, isTold: payload.told === true }
}

export const recordOf = (account: Pick<Account, "key">, { renew_at, secret }: Credential): CredentialRecord =>
  account.key === undefined
    ? { kind: "grant", payload: { secret: Redacted.value(secret), renew_at } }
    : { kind: "api-key", key: Redacted.value(secret) }

export const endedRecord = (at: Time, isTold: boolean): CredentialRecord =>
  ({ kind: "grant", payload: { ended_at: at, ...(isTold ? { told: true } : {}) } })
