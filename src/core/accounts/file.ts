import { Clock, Effect } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { holdLock } from "../records/lock.ts"
import { machineLock, readOpened } from "../records/machine-files.ts"
import type { Opened } from "../records/machine-files.ts"
import type { Refused } from "../schema/errors.ts"
import { Day } from "../schema/ids.ts"
import { checkYamlFile, printYamlFile, yamlFiles } from "../schema/machine/index.ts"
import type { Accounts } from "../schema/machine/index.ts"
import { Files } from "../services/platform.ts"
import type { FileFailed } from "../services/platform.ts"

// `~/.mstack/accounts.yaml`. The records read it too, with the same reader.

export const today = Effect.map(Clock.currentTimeMillis, (now) => Day.make(new Date(now).toISOString().slice(0, 10)))

export interface AccountsFile {
  readonly opened: Opened
  /** Refuses what breaks its rules. The same file back is no write. */
  readonly write: (next: Accounts) => Effect.Effect<void, Refused | FileFailed, Files>
}

/** Read under its lock, that is held while `body` works: two terminals lose nothing. */
export const holdAccounts = <A, E, R>(body: (file: AccountsFile) => Effect.Effect<A, E, R>) =>
  Effect.scoped(Effect.gen(function*() {
    const { mstackHome } = yield* Place
    yield* holdLock(machineLock(mstackHome, yamlFiles.accounts))
    const opened = yield* readOpened
    return yield* body({
      opened,
      write: Effect.fnUntraced(function*(next: Accounts) {
        if (next === opened.accounts) return
        const [broken] = checkYamlFile(yamlFiles.accounts, next, yield* today)
        if (broken !== undefined) return yield* broken
        const text = yield* Effect.fromResult(printYamlFile(yamlFiles.accounts, next))
        yield* (yield* Files).write(join(mstackHome, yamlFiles.accounts.name), text)
      })
    })
  }))

export const changeAccounts = <A, E, R>(edit: (opened: Opened) => Effect.Effect<readonly [Accounts, A], E, R>) =>
  holdAccounts(({ opened, write }) =>
    Effect.flatMap(edit(opened), ([next, answer]) => Effect.as(write(next), answer)))
