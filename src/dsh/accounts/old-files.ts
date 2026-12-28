import type { CredentialRecord } from "@deepseek-ai/dsh-credentials"
import { Effect, Option, Redacted, Schema } from "effect"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Place } from "../../core/program/place.ts"
import { noAccounts, readMachineFile } from "../../core/records/machine-files.ts"
import type { Unavailable } from "../../core/schema/errors.ts"
import { Time } from "../../core/schema/ids.ts"
import type { AccountId } from "../../core/schema/ids.ts"
import { yamlFiles } from "../../core/schema/machine/index.ts"
import type { Account } from "../../core/schema/machine/index.ts"
import { Files } from "../../core/services/platform.ts"
import type { FileFailed } from "../../core/services/platform.ts"
import type { Change } from "./document.ts"
import { endedRecord, recordOf } from "./kept.ts"

// Before 2026-12-25 mstack had a file for each key and for each sign-in. They go to the document of dsh once, when a
// program first needs a secret, and then the file is taken out. Until then the secret is read where it is. A file whose secret is not in the document stays: it may
// be the only place that has it.

const OldSignIn = Schema.fromJsonString(Schema.Struct({
  secret: Schema.String,
  renew_at: Schema.NullOr(Time),
  ended_at: Schema.optionalKey(Time),
  told: Schema.optionalKey(Schema.Literal(true))
}))
const readSignIn = Schema.decodeUnknownOption(OldSignIn)

const fileOf = (mstackHome: string, { id, key }: Account) =>
  key === undefined ? join(mstackHome, "credentials", id) : join(mstackHome, "keys", key.slice("file:".length))

/** Undefined for one that was cut, or that is empty. */
const recordIn = (account: Account, text: string): CredentialRecord | undefined => {
  if (account.key !== undefined) return text.trim() === "" ? undefined : recordOf(account, { secret: Redacted.make(text.trim()), renew_at: null })
  const old = Option.getOrUndefined(readSignIn(text))
  if (old?.ended_at !== undefined) return endedRecord(old.ended_at, old.told === true)
  return old === undefined || old.secret === "" ? undefined : recordOf(account, { secret: Redacted.make(old.secret), renew_at: old.renew_at })
}

/** One whose secret is still only in its file. */
export interface OldFile {
  /** What it has now: another program may have moved it. */
  readonly read: Effect.Effect<CredentialRecord | undefined>
  /** Cut in the middle, or done by two programs at once, it ends the same: what the document has already is newer. */
  readonly move: (change: Change, times: number) => Effect.Effect<void, FileFailed | Unavailable>
}

/**
 * Looks at the files that are there, with no lock: one that stays is there each time that a program starts, and nobody has
 * to wait for the renewals of others because of it. It gives the ones that have to be moved, and moving needs the lock.
 */
export const lookAtOldFiles = Effect.fnUntraced(function*(
  { keepOnDisk, now }: { readonly now: (account: AccountId) => Effect.Effect<CredentialRecord | undefined>; readonly keepOnDisk: Effect.Effect<void> }
) {
  const files = yield* Files
  const { mstackHome } = yield* Place
  const { accounts } = (yield* readMachineFile(join(mstackHome, yamlFiles.accounts.name), yamlFiles.accounts)) ?? noAccounts
  const toMove = new Map<AccountId, OldFile>()
  yield* Effect.forEach(accounts, Effect.fnUntraced(function*(account) {
    const path = fileOf(mstackHome, account)
    // One that others can read stays where it is, and its account has to be opened again. The others go on
    const secret = files.readSecret(path).pipe(
      Effect.catch((error) => Effect.as(Effect.logWarning(`${account.id}: ${error.message}`), undefined))
    )
    const read = Effect.map(secret, (secret) => secret === undefined ? undefined : recordIn(account, Redacted.value(secret)))
    const stays = (why: string) =>
      Effect.logWarning(`${account.id}: ${path} was not used and stays there, because ${why}. \`mstack account add ${account.provider}\` gives another one, and then that file can be deleted`)
    const ends = Effect.fnUntraced(function*(isTaken: boolean) {
      if (!isTaken) return yield* stays("the store of credentials has another one for this account")
      yield* files.remove(path)
      yield* Effect.logInfo(`${account.id}: its secret went from ${path} to the store of credentials`)
    })

    const text = yield* secret
    if (text === undefined) return
    if (!/^[a-z]/.test(account.id)) {
      // dsh cannot name it. Its own refusal says so when it is used, and the others do not wait for it
      return yield* Effect.logWarning(`${account.id}: its secret stays in ${path}, because its name does not begin with a letter`)
    }
    const old = recordIn(account, Redacted.value(text))
    if (old === undefined) return yield* stays("nothing in it can be read")
    const its = yield* now(account.id)
    if (its !== undefined) {
      const isSame = isDeepStrictEqual(its, old)
      // The same one is there after a cut between the two steps, and who was cut may not have taken it to the disk
      if (isSame) yield* keepOnDisk
      return yield* ends(isSame)
    }
    toMove.set(account.id, {
      read,
      move: Effect.fnUntraced(function*(change, times) {
        const isTaken = yield* change(account.id, (now) =>
          // Read again with the lock held: one that is gone was moved, and its account may be closed since then
          Effect.map(read, (old) =>
            old === undefined ? [undefined, undefined] as const
              : now === undefined ? [true, old] as const : [isDeepStrictEqual(now, old), undefined] as const), times)
        if (isTaken !== undefined) yield* ends(isTaken)
      })
    })
  }), { discard: true })
  return toMove
})
