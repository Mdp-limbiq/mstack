import type { Exporter, Message } from "@deepseek-ai/cordis"
import type { CredentialKey, CredentialRecord } from "@deepseek-ai/dsh-credentials"
import type { LocalCredentialProvider } from "@deepseek-ai/dsh-credentials-local"
import { Context, Data, Effect, Exit, Scope, Semaphore } from "effect"
import { open as openFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import type { AccountId } from "../../core/schema/ids.ts"
import { FileFailed, Files } from "../../core/services/platform.ts"
import { lookAtOldFiles } from "./old-files.ts"
import type { OldFile } from "./old-files.ts"

// The keys and the sign-ins of the computer are in one document, that dsh's own provider of credentials keeps: its format,
// its atomic writes with mode 0600, its refusal of a file that others can read, its watch of what other programs write,
// and its lock between processes. The dsh of each project and the programs that run in a shell use the same code of dsh, so
// nobody else writes that format. Here is only what starts it, and how what it says is told.

/** Its folder is closed to the roles, and with it the lock and the temporary files that dsh puts beside it. */
export const documentOf = (mstackHome: string) => join(mstackHome, "credentials", "credentials.yaml")

/** In the log of a program that waits, that would look stopped. */
export const waitsForAnother = "another program is changing the sign-ins or the keys, and this one waits for it"
const saysItWaitsAfter = "500 millis"

/** dsh waits 30 seconds for its lock, and there may be a renewal of more than one account before this one. */
const timesThatItWaits = 2

/** It does not go out of here: whoever asked is told `Unavailable`. */
class LockHeld extends Data.TaggedError("LockHeld")<{}> {}

/** What is decided with the lock held: what it gives, and what is written. Undefined leaves what is there. */
export type Decide<A, E, R> = (now: CredentialRecord | undefined) => Effect.Effect<readonly [A, CredentialRecord | undefined], E, R>
export type Change = <A, E, R>(account: AccountId, decide: Decide<A, E, R>, times?: number) => Effect.Effect<A, E | FileFailed | Unavailable, R>

interface Running {
  readonly provider: LocalCredentialProvider
  readonly keyOf: (account: AccountId) => CredentialKey | undefined
  readonly end: () => Promise<void>
}

/** Loaded when somebody needs a secret: most programs of a shell need none. */
const run = async (path: string, warn: (text: string) => void): Promise<Running> => {
  const [{ Context: Cordis, Logger }, { credentialKey, isCredentialKeySegment }, { LocalCredentialProvider }] = await Promise.all([
    import("@deepseek-ai/cordis"),
    import("@deepseek-ai/dsh-credentials"),
    import("@deepseek-ai/dsh-credentials-local")
  ])
  // A context of its own: in the dsh that is running, who answers for the credentials is mstack, by session
  const context = new Cordis()
  const toWarn: Exporter = {
    colors: false,
    export: (message: Message) => message.type === "warn" ? warn(Logger.format(toWarn, message)) : undefined
  }
  context.logger.exporter(toWarn)
  const running = context.plugin(LocalCredentialProvider, { path })
  await running
  return {
    provider: context.get("credentials") as LocalCredentialProvider,
    keyOf: (account) => isCredentialKeySegment(account) ? credentialKey("mstack", account) : undefined,
    end: async () => running.dispose()
  }
}

export const makeDocument = Effect.gen(function*() {
  const given = yield* Effect.context<Files | Place>()
  const files = Context.get(given, Files)
  const path = documentOf(Context.get(given, Place).mstackHome)
  const scope = yield* Effect.scope
  const log = Effect.runForkWith(given)

  const stillHeld = new Unavailable({ needs: `${path}.lock`, says: `${waitsForAnother}. If no program of mstack is running, delete that file` })
  const isHeld = (error: unknown) => (error as { readonly code?: unknown }).code === "FILE_LOCK_TIMEOUT"
  /** dsh takes care that no value is in what it says. */
  const failed = (error: unknown) =>
    new FileFailed({
      path,
      reason: "Other",
      why: (error instanceof Error ? error.message : String(error)).replace(/^credentials-local: /, "").replace(`${path} `, "")
    })

  const keyOf = ({ keyOf }: Running, account: AccountId) =>
    Effect.suspend(() => {
      const key = keyOf(account)
      return key === undefined
        ? Effect.fail(new Unavailable({ needs: account, says: "dsh keeps an account whose name begins with a letter. Change its `id` in accounts.yaml" }))
        : Effect.succeed(key)
    })

  /** As this program knows it. */
  const recordIn = ({ keyOf, provider }: Running, account: AccountId) => {
    const key = keyOf(account)
    return key === undefined ? Effect.undefined : Effect.promise(() => provider.readRecord(key))
  }

  /** dsh leaves the fsync for later, and a cut of the power could take every account of the computer at once. */
  const keepOnDisk = Effect.ignore(Effect.tryPromise(async () => {
    for (const one of [path, dirname(path)]) {
      const file = await openFile(one, "r")
      await file.sync().finally(() => file.close())
    }
  }))

  const saysItWaits = <A, E, R>(account: AccountId, isWaiting: () => boolean, work: Effect.Effect<A, E, R>) => {
    const say = Effect.suspend(() => isWaiting() ? Effect.logInfo(`${account}: ${waitsForAnother}`) : Effect.void)
    return Effect.scoped(Effect.andThen(Effect.forkScoped(Effect.interruptible(Effect.delay(say, saysItWaitsAfter))), work))
  }

  /**
   * dsh gives no way back once its lock is asked for. Who goes away before its turn changes nothing. After it, what was
   * begun ends and is written: a provider that gave another sign-in does not take the one of before.
   */
  const once = <A, E, R>(running: Running, account: AccountId, decide: Decide<A, E, R>) =>
    Effect.flatMap(Effect.all([keyOf(running, account), Effect.context<R>()]), ([key, context]) => {
      let isGone = false
      let deciding: Promise<Exit.Exit<readonly [A, CredentialRecord | undefined], E>> | undefined
      const change = Effect.callback<A, E | FileFailed | LockHeld>((resume) => {
        running.provider.modifyRecord(key, async (now) => {
          if (isGone) return undefined
          const decided = await (deciding = Effect.runPromiseExitWith(context)(decide(now)))
          return Exit.isSuccess(decided) ? decided.value[1] : undefined
        }).then(async () => {
          const decided = await deciding
          if (decided === undefined) return
          resume(Exit.isSuccess(decided)
            ? Effect.as(decided.value[1] === undefined ? Effect.void : keepOnDisk, decided.value[0])
            : Effect.failCause(decided.cause))
        }).catch((error: unknown) =>
          resume(Effect.fail(isHeld(error) ? new LockHeld() : failed(error))))
        return Effect.promise(async () => {
          isGone = true
          await deciding
        })
      })
      return saysItWaits(account, () => deciding === undefined, change)
    })

  const deleteOnce = ({ provider }: Running, account: AccountId, key: CredentialKey) =>
    saysItWaits(account, () => true, Effect.tryPromise({
      try: () => provider.deleteRecord(key),
      catch: (error) => isHeld(error) ? new LockHeld() : failed(error)
    }))

  const tryAgain = <A, E, R>(account: AccountId, work: Effect.Effect<A, E | LockHeld, R>, times: number): Effect.Effect<A, E | Unavailable, R> =>
    Effect.matchEffect(work, {
      onSuccess: Effect.succeed,
      onFailure: (error) => {
        if (!(error instanceof LockHeld)) return Effect.fail(error as Exclude<typeof error, LockHeld>)
        // dsh sees by itself that the program that had it is over, except when another one has its number since then, or
        // when it was killed before it wrote its number
        if (times <= 1) return Effect.fail(stillHeld)
        return Effect.andThen(Effect.logWarning(`${account}: ${waitsForAnother}: ${path}.lock`), tryAgain(account, work, times - 1))
      }
    })

  const changeOf = (running: Running): Change => (account, decide, times = timesThatItWaits) =>
    tryAgain(account, once(running, account, decide), times)

  // At the first need, and again when it could not: a file that the owner mends works with no restart
  let running: Running | undefined
  /** The ones that are not in the document yet. Undefined until the files of before were looked at. */
  let toMove: Map<AccountId, OldFile> | undefined
  const one = yield* Semaphore.make(1)

  const moveOldFile = (running: Running, account: AccountId, times = timesThatItWaits) =>
    Effect.suspend(() => {
      const old = toMove?.get(account)
      return old === undefined ? Effect.void : Effect.andThen(old.move(changeOf(running), times), Effect.sync(() => void toMove?.delete(account)))
    })
  /** It stops at the first one that did not get the lock: the others would wait for the same. */
  const moveAll = (running: Running) =>
    Effect.forEach([...toMove?.keys() ?? []], (account) =>
      moveOldFile(running, account, 1).pipe(
        Effect.tapError((error) => Effect.logWarning(`${account}: its secret stays for now in the file of before: ${error.message}`)),
        Effect.catchTag("FileFailed", () => Effect.void)
      ), { discard: true }).pipe(Effect.ignore)
  /**
   * Beside the rest: moving waits for the lock, and who only reads does not. A program that ends lets it end first, or the
   * short ones would never move any.
   */
  let isMoving = false
  const moveBeside = (running: Running) =>
    Effect.suspend(() => {
      if (isMoving || toMove === undefined || toMove.size === 0) return Effect.void
      isMoving = true
      return moveAll(running).pipe(
        Effect.ensuring(Effect.sync(() => void (isMoving = false))),
        Effect.uninterruptible,
        Effect.forkIn(scope, { startImmediately: true })
      )
    })

  const start = Effect.gen(function*() {
    // dsh does not see what others write later in a folder that was not there. If it cannot be made, dsh says why
    yield* Effect.ignore(files.makeFolder(dirname(path), 0o700))
    const its = running ??= yield* Effect.acquireRelease(
      Effect.tryPromise({ try: () => run(path, (text) => void log(Effect.logWarning(text))), catch: failed }),
      // What is being changed ends first
      ({ end }) => Effect.promise(end)
    ).pipe(Scope.provide(scope))
    toMove ??= yield* Effect.provideContext(lookAtOldFiles({ now: (account) => recordIn(its, account), keepOnDisk }), given)
    return its
  })
  const open = Effect.suspend(() => running !== undefined && toMove !== undefined ? Effect.succeed(running) : one.withPermit(start)).pipe(
    Effect.tap(moveBeside)
  )

  const change: Change = (account, decide, times) =>
    Effect.flatMap(open, (its) => Effect.andThen(moveOldFile(its, account, times), changeOf(its)(account, decide, times)))
  return {
    /** As this program knows it, and it waits for nobody. What another one writes is here some tenths of a second later. */
    read: Effect.fnUntraced(function*(account: AccountId) {
      const its = yield* open
      yield* keyOf(its, account)
      return (yield* recordIn(its, account)) ?? (yield* toMove?.get(account)?.read ?? Effect.undefined)
    }),
    /** With what is in the file now, and one at a time in the whole computer. */
    change,
    remove: Effect.fnUntraced(function*(account: AccountId) {
      const its = yield* open
      const key = yield* keyOf(its, account)
      yield* moveOldFile(its, account)
      yield* tryAgain(account, deleteOnce(its, account, key), timesThatItWaits)
    })
  }
})
